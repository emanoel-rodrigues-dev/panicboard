-- a função "integracoes" usa a chave de serviço: em produção o service_role não recebe permissão sozinho
grant select, insert, update on public.integracoes to service_role;
