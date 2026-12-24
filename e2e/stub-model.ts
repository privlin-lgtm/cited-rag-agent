import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { MessageCreateParams, SearchResultBlockParam } from '@anthropic-ai/sdk/resources/messages';
import { cited } from './cited';

const searchResults = ({ messages }: MessageCreateParams) =>
  messages
    .flatMap(({ content }) => (typeof content === 'string' ? [] : content))
    .flatMap((block) => (block.type === 'tool_result' && Array.isArray(block.content) ? block.content : []))
    .filter((block): block is SearchResultBlockParam => block.type === 'search_result');

const cite = (results: SearchResultBlockParam[], { file, page, quote }: (typeof cited)[number]) => {
  const title = `${file} · p. ${page}`;
  const index = results.findIndex((result) => `${result.title} · `.startsWith(`${title} · `) && result.content.some(({ text }) => text.includes(quote)));
  if (index < 0) throw new Error(`the search did not return "${quote}" from ${title}`);
  const block = results[index].content.findIndex(({ text }) => text.includes(quote));
  return {
    type: 'search_result_location',
    search_result_index: index,
    start_block_index: block,
    end_block_index: block + 1,
    cited_text: results[index].content[block].text,
    source: results[index].source,
    title,
  };
};

const reply = (request: MessageCreateParams) => {
  const results = searchResults(request);
  const blocks = results.length
    ? cited.map((entry) => ({
        start: { type: 'text', text: '', citations: [] },
        deltas: [
          { type: 'text_delta', text: entry.answer },
          { type: 'citations_delta', citation: cite(results, entry) },
        ],
      }))
    : cited.map(({ terms }, i) => ({
        start: { type: 'tool_use', id: `toolu_${i}`, name: 'keyword_search', input: {} },
        deltas: [{ type: 'input_json_delta', partial_json: JSON.stringify({ terms, k: 10 }) }],
      }));
  const usage = { input_tokens: 1, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };
  return [
    { type: 'message_start', message: { id: 'msg_stub', type: 'message', role: 'assistant', model: request.model, content: [], stop_reason: null, stop_sequence: null, usage } },
    ...blocks.flatMap(({ start, deltas }, index) => [
      { type: 'content_block_start', index, content_block: start },
      ...deltas.map((delta) => ({ type: 'content_block_delta', index, delta })),
      { type: 'content_block_stop', index },
    ]),
    { type: 'message_delta', delta: { stop_reason: results.length ? 'end_turn' : 'tool_use', stop_sequence: null }, usage },
    { type: 'message_stop' },
  ];
};

export const startStubModel = async () => {
  const server = createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk;
    try {
      const events = reply(JSON.parse(body) as MessageCreateParams);
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.end(events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(''));
    } catch (error) {
      response.writeHead(400, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: String(error) } }));
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, stop: () => server.close() };
};
