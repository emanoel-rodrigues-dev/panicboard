-- Integrações: tarefas do Jira no quadro e reuniões das agendas (link iCal do Google Agenda ou do Outlook).
-- O token do Jira e o link secreto da agenda ficam na coluna "segredo", que o navegador não lê:
-- só a função "integracoes" (com a chave de serviço) usa, para buscar os dados lá fora.

-- de onde a demanda veio (null: criada no PanicBoard)
alter table public.demandas
  add column if not exists origem jsonb check (origem is null or jsonb_typeof(origem) = 'object');

-- tarefas do Jira excluídas no PanicBoard: a sincronização não traz de volta
alter table public.contadores
  add column if not exists jira_fora jsonb not null default '[]'::jsonb check (jsonb_typeof(jira_fora) = 'array');

create table public.integracoes (
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  id uuid not null default gen_random_uuid(),
  tipo text not null check (tipo in ('jira', 'agenda')),
  nome text not null check (length(nome) between 1 and 80),
  config jsonb not null default '{}'::jsonb check (jsonb_typeof(config) = 'object'),
  segredo text not null check (length(segredo) between 1 and 2000),
  criado timestamptz not null default now(),
  primary key (user_id, id)
);

alter table public.integracoes enable row level security;
create policy "dono" on public.integracoes for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
revoke all on public.integracoes from anon, authenticated;
-- o navegador lista (sem o segredo) e remove; criar só pela função, que testa a conexão antes de guardar
grant select (user_id, id, tipo, nome, config, criado), delete on public.integracoes to authenticated;
