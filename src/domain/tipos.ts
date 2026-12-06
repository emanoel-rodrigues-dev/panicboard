export type Status = 'backlog' | 'fazer' | 'fazendo' | 'revisao' | 'feito';
export type Prioridade = 'alta' | 'media' | 'baixa';
export type Regra = 'atrasado' | 'prazo_apertado' | 'abandonado' | 'em_dia';
export type EstadoItem = 'atrasado' | 'prazo_apertado' | 'normal' | 'feito';

export interface Projeto {
  id: string;
  sigla: string;
  nome: string;
  curto: string;
  cor: string;
  /** cor do texto sobre a cor do projeto */
  tinta: string;
  /** some do radar, do quadro e das listas de escolha; as demandas continuam guardadas */
  arquivado?: boolean;
}

export interface Passo { t: string; feito: boolean }
/** imagem anexada: o arquivo fica no armazém de imagens (navegador ou Supabase Storage), aqui só os dados dela */
export interface Imagem { id: string; nome: string; largura: number; altura: number; em: string }
export interface Evento { em: string; texto: string }

/** campos que vêm do Jira e podem ser atualizados por ele */
export type CamposJira = Pick<Item, 'titulo' | 'status' | 'prioridade' | 'prazo' | 'descricao'>;

/** demanda trazida do Jira: o que muda no PanicBoard nunca volta para lá */
export interface OrigemJira {
  tipo: 'jira';
  /** endereço do Jira, como empresa.atlassian.net */
  site: string;
  /** chave da tarefa no Jira (PROJ-123) */
  chave: string;
  /** como os campos estavam no Jira na última sincronização: só o que mudou lá desde então sobrescreve o daqui */
  base: CamposJira;
  /** o que o Jira mostra da tarefa, só para ler aqui (ausente nas trazidas antes disso) */
  info?: InfoJira;
  /** anotações da pessoa no card do Jira: ficam só aqui, a sincronização não mexe */
  notas?: string;
}

export interface InfoJira {
  /** nome do status no Jira, como "Em andamento" */
  status: string;
  tipo: string;
  responsavel: string | null;
  relator: string | null;
  etiquetas: string[];
  /** tarefa pai ou épico */
  pai: { chave: string; titulo: string } | null;
  criado: string | null;
  atualizado: string | null;
}

export interface Item {
  id: string;
  projeto: string;
  titulo: string;
  status: Status;
  prioridade: Prioridade;
  /** ISO 8601 ou null */
  prazo: string | null;
  descricao: string;
  checklist: Passo[];
  /** ausente nas demandas de antes das imagens */
  imagens?: Imagem[];
  historico: Evento[];
  criado: string;
  atualizado: string;
  /** ausente nas demandas criadas no PanicBoard */
  origem?: OrigemJira;
}

export interface Ideia {
  id: string;
  texto: string;
  criado: string;
  /** id da demanda criada a partir da ideia */
  promovida: string | null;
}

export interface Estado {
  versao: 2;
  projetos: Projeto[];
  itens: Item[];
  ideias: Ideia[];
  seq: Record<string, number>;
  seqIdeia: number;
  /** quantas vezes o GIF de cada regra foi trocado */
  girar: Partial<Record<Regra, number>>;
  /** tarefas do Jira excluídas aqui ("site/CHAVE"): a sincronização não traz de volta */
  jiraFora?: string[];
}

export interface Reacao {
  id: string;
  personagem: string;
  obra: string;
  fala_curta_pt: string;
  gif: string;
  still: string;
  pagina: string;
}
