-- IA (Gemini): a chave de cada pessoa fica no "segredo" da integração, como os tokens do Jira
alter table public.integracoes drop constraint if exists integracoes_tipo_check;
alter table public.integracoes add constraint integracoes_tipo_check check (tipo in ('jira', 'agenda', 'ia'));
