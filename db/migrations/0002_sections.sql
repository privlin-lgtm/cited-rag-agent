alter table documents add column supersedes text;
alter table chunks add column section text, add column parent int;
alter table chunks add column section_tsv tsvector generated always as (to_tsvector('english', coalesce(section, '') || ' ' || content)) stored;
create index on chunks (document_id, parent);
create index on chunks using gin (section_tsv);
