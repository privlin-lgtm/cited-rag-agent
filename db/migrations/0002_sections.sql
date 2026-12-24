alter table documents add column supersedes text;

alter table chunks
  add column section text,
  add column parent int;
create index on chunks (document_id, parent);
