import { Pool } from 'pg';
import fs from 'fs';
import path from 'path';
import { Cliente, Aeronave, HistoricoVoo, VooAuditoriaEntry, ComponenteControlado, InspecaoPeriodica, RevisaoLaudo, UsuarioOficina, UsuarioPiloto, Caderneta, AnexoComponente, HistoricoCumprimento } from '../types';

let pool: Pool | null = null;
let dbConnectionError: string | null = null;

const CONFIG_FILE_PATH = path.join(process.cwd(), 'db-config.json');

// Função auxiliar para carregar a URL dinâmica se gravada
function getActiveDatabaseUrl(): string | undefined {
  if (fs.existsSync(CONFIG_FILE_PATH)) {
    try {
      const data = fs.readFileSync(CONFIG_FILE_PATH, 'utf8');
      const parsed = JSON.parse(data);
      if (parsed.databaseUrl) {
        return parsed.databaseUrl;
      }
    } catch (e) {
      console.error('Erro ao ler db-config.json:', e);
    }
  }
  return process.env.DATABASE_URL;
}

function getPoolConfig(customUrl?: string) {
  const activeUrl = customUrl || getActiveDatabaseUrl();
  const pgHost = process.env.PGHOST || process.env.POSTGRES_HOST;
  
  if (activeUrl) {
    return { connectionString: activeUrl };
  }
  
  return {
    host: pgHost,
    user: process.env.PGUSER || process.env.POSTGRES_USER,
    password: process.env.PGPASSWORD || process.env.POSTGRES_PASSWORD,
    database: process.env.PGDATABASE || process.env.POSTGRES_DB || 'postgres',
    port: parseInt(process.env.PGPORT || process.env.POSTGRES_PORT || '5432', 10),
    ssl: process.env.PGSSL === 'true' || activeUrl?.includes('ssl') ? { rejectUnauthorized: false } : undefined
  };
}

function setupPool(customUrl?: string) {
  try {
    if (pool) {
      pool.end().catch(() => {});
    }
    const config = getPoolConfig(customUrl);
    pool = new Pool({
      ...config,
      max: 15,
      idleTimeoutMillis: 15000,
      connectionTimeoutMillis: 30000,
      keepAlive: true,
      keepAliveInitialDelayMillis: 10000,
      statement_timeout: 120000,
      query_timeout: 120000,
    });
    pool.on('error', (err) => {
      console.error('Erro em cliente ocioso do PostgreSQL Pool:', err?.message || err);
    });
    dbConnectionError = null;
    console.log('PostgreSQL Pool configurado dinamicamente com sucesso.');
  } catch (err: any) {
    dbConnectionError = err?.message || String(err);
    console.error('Falha ao configurar Pool do PostgreSQL:', err);
  }
}

// Inicialização inicial do Pool principal
const initialUrl = getActiveDatabaseUrl();
const initialPgHost = process.env.PGHOST || process.env.POSTGRES_HOST;

if (initialUrl || initialPgHost) {
  setupPool();
} else {
  dbConnectionError = 'Variáveis de ambiente de banco de dados (DATABASE_URL ou PGHOST) não configuradas no sistema.';
  console.error(dbConnectionError);
}

// Para reconfigurar o banco em tempo de execução via tela de erro
export async function reconfigureAndInitDb(newUrl: string): Promise<void> {
  if (!newUrl || (!newUrl.startsWith('postgres://') && !newUrl.startsWith('postgresql://'))) {
    throw new Error('A URL de conexão deve iniciar com postgres:// ou postgresql://');
  }

  // Tenta conectar usando um pool temporário de validação
  const testPool = new Pool({
    connectionString: newUrl,
    connectionTimeoutMillis: 5000,
  });

  try {
    const client = await testPool.connect();
    client.release();
  } catch (err: any) {
    throw new Error(`Falha ao conectar com essa URL na base de dados: ${err.message}`);
  } finally {
    await testPool.end().catch(() => {});
  }

  // Grava a URL no arquivo local se funcionar
  try {
    fs.writeFileSync(CONFIG_FILE_PATH, JSON.stringify({ databaseUrl: newUrl }, null, 2), 'utf8');
  } catch (err: any) {
    throw new Error(`Não foi possível salvar o arquivo de configuração db-config.json: ${err.message}`);
  }

  // Recria o pool principal
  setupPool(newUrl);

  // Inicializa tabelas
  await initDb();
}

// Para exportarmos o estado do banco
export function getDbConnectionStatus() {
  if (dbConnectionError) {
    return { connected: false, error: dbConnectionError };
  }
  if (!pool) {
    return { connected: false, error: 'Database Pool não inicializado.' };
  }
  return { connected: true, error: null };
}

export function setDbConnectionError(err: string | null) {
  if (err) {
    console.error('PostgreSQL query error:', err);
  }
}

function checkPool(): Pool {
  if (!pool) {
    throw new Error(dbConnectionError || 'O pool de conexão ao banco de dados não foi inicializado.');
  }
  return pool;
}

function isTransientDbError(err: any): boolean {
  const msg = String(err?.message || err || '').toLowerCase();
  const code = String(err?.code || '').toUpperCase();
  return (
    msg.includes('connection terminated unexpectedly') ||
    msg.includes('connection terminated') ||
    msg.includes('client has encountered a connection error') ||
    msg.includes('query read timeout') ||
    msg.includes('socket hang up') ||
    msg.includes('econnreset') ||
    msg.includes('etimedout') ||
    msg.includes('epipe') ||
    msg.includes('terminating connection due to administrator command') ||
    code === 'ECONNRESET' ||
    code === 'ETIMEDOUT' ||
    code === 'EPIPE' ||
    code === '57P01' ||
    code === '57P02' ||
    code === '57P03'
  );
}

async function queryWithRetry<T>(fn: () => Promise<T>, retries = 2): Promise<T> {
  let lastErr: any;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      return await fn();
    } catch (err: any) {
      lastErr = err;
      if (attempt < retries && isTransientDbError(err)) {
        await new Promise((r) => setTimeout(r, 250 * (attempt + 1)));
        continue;
      }
      throw err;
    }
  }
  throw lastErr;
}

type TabelaComAnexo = 'componentes' | 'revisoes' | 'cadernetas';

interface AnexoMetaItem {
  nome: string;
  isImage?: boolean;
}

function isAnexoImageData(nome: string, dados?: string, isImageFlag?: boolean): boolean {
  if (isImageFlag) return true;
  if (dados && dados.startsWith('data:image/')) return true;
  return /\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(nome || '');
}

function buildAnexosMeta(list: AnexoComponente[]): AnexoMetaItem[] {
  return list.map((a) => {
    const img = isAnexoImageData(a.nome, a.dados, a.isImage);
    return img ? { nome: a.nome, isImage: true } : { nome: a.nome };
  });
}

function parseAnexosMeta(raw: any): AnexoMetaItem[] | null {
  if (raw === null || raw === undefined) return null;
  try {
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item: any) => item && item.nome)
      .map((item: any) => ({
        nome: String(item.nome),
        ...(item.isImage ? { isImage: true } : {}),
      }));
  } catch {
    return [];
  }
}

function buildLightAnexos(
  tabela: TabelaComAnexo,
  id: string,
  metaList: AnexoMetaItem[]
): AnexoComponente[] {
  return metaList.map((m, idx) => ({
    nome: m.nome,
    dados: `/api/arquivo/${tabela}/${encodeURIComponent(id)}/${idx}`,
    preserveIndex: idx,
    ...(m.isImage ? { isImage: true } : {}),
  }));
}

// Inicializa tabelas no PostgreSQL
export async function initDb() {
  if (dbConnectionError) {
    console.warn('Pulando initDb devido ao erro de configuração inicial do pool.');
    return;
  }
  if (!pool) {
    dbConnectionError = 'PostgreSQL Pool não configurado.';
    return;
  }
  
  let client;
  try {
    client = await pool.connect();
  } catch (err: any) {
    dbConnectionError = 'Falha de Conexão com o Banco de Dados PostgreSQL: ' + (err?.message || String(err));
    console.error(dbConnectionError, err);
    return;
  }
  
  if (client) {
    try {
      console.log('Verificando/Criando tabelas no PostgreSQL...');
      
      // Criar tabelas se não existirem
      await client.query(`
        CREATE TABLE IF NOT EXISTS clientes (
          id VARCHAR(100) PRIMARY KEY,
          nome VARCHAR(255) NOT NULL,
          email VARCHAR(255),
          telefone VARCHAR(50),
          documento VARCHAR(50),
          endereco TEXT,
          whatsapp VARCHAR(50),
          tipo_pessoa VARCHAR(20) DEFAULT 'PF',
          senha VARCHAR(255),
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        );

        -- Garante suporte a evolução do schema caso a tabela já exista
        ALTER TABLE clientes ADD COLUMN IF NOT EXISTS endereco TEXT;
        ALTER TABLE clientes ADD COLUMN IF NOT EXISTS whatsapp VARCHAR(50);
        ALTER TABLE clientes ADD COLUMN IF NOT EXISTS tipo_pessoa VARCHAR(20) DEFAULT 'PF';
        ALTER TABLE clientes ADD COLUMN IF NOT EXISTS senha VARCHAR(255);
        
        CREATE TABLE IF NOT EXISTS aeronaves (
          id VARCHAR(100) PRIMARY KEY,
          matricula VARCHAR(50) UNIQUE NOT NULL,
          modelo VARCHAR(100) NOT NULL,
          fabricante VARCHAR(100) NOT NULL,
          ano INTEGER,
          horas_totais DOUBLE PRECISION DEFAULT 0,
          horas_motor DOUBLE PRECISION DEFAULT 0,
          horas_helice DOUBLE PRECISION DEFAULT 0,
          cliente_id VARCHAR(100),
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          CONSTRAINT fk_cliente FOREIGN KEY (cliente_id) REFERENCES clientes(id) ON DELETE CASCADE
        );

        -- Garante evolução para aeronaves
        ALTER TABLE aeronaves ADD COLUMN IF NOT EXISTS horas_motor DOUBLE PRECISION DEFAULT 0;
        ALTER TABLE aeronaves ADD COLUMN IF NOT EXISTS horas_helice DOUBLE PRECISION DEFAULT 0;
        ALTER TABLE aeronaves ADD COLUMN IF NOT EXISTS numero_serie VARCHAR(100);
        
        CREATE TABLE IF NOT EXISTS historico_voos (
          id VARCHAR(100) PRIMARY KEY,
          aeronave_id VARCHAR(100) NOT NULL,
          numero_sequencial INTEGER,
          data VARCHAR(20) NOT NULL,
          de VARCHAR(4),
          para VARCHAR(4),
          partida VARCHAR(5),
          decolagem VARCHAR(5),
          pouso VARCHAR(5),
          corte VARCHAR(5),
          pax INTEGER DEFAULT 0,
          pc INTEGER DEFAULT 0,
          canac VARCHAR(6),
          funcao_piloto VARCHAR(20) DEFAULT 'P1',
          horas_voo DOUBLE PRECISION NOT NULL,
          horas_diurno DOUBLE PRECISION DEFAULT 0,
          horas_noturno DOUBLE PRECISION DEFAULT 0,
          horas_ifr DOUBLE PRECISION DEFAULT 0,
          combustivel_total VARCHAR(100),
          carga_total VARCHAR(100),
          natureza_voo VARCHAR(50) DEFAULT 'privado',
          segundo_tripulante_nome VARCHAR(255),
          segundo_tripulante_canac VARCHAR(6),
          segundo_tripulante_funcao VARCHAR(20),
          piloto VARCHAR(255),
          descricao TEXT,
          discrepancia_status VARCHAR(50) DEFAULT 'sem_discrepancias',
          discrepancia_texto TEXT,
          discrepancia_detectada_por VARCHAR(255),
          acao_corretiva_texto TEXT,
          acao_corretiva_executante VARCHAR(255),
          acao_corretiva_data VARCHAR(20),
          assinatura_piloto_nome VARCHAR(255),
          assinatura_piloto_canac VARCHAR(6),
          assinatura_piloto_em VARCHAR(64),
          assinatura_operador_nome VARCHAR(255),
          assinatura_operador_perfil VARCHAR(50),
          assinatura_operador_em VARCHAR(64),
          retificado BOOLEAN DEFAULT FALSE,
          auditoria TEXT,
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          CONSTRAINT fk_aeronave_voo FOREIGN KEY (aeronave_id) REFERENCES aeronaves(id) ON DELETE CASCADE
        );

        ALTER TABLE historico_voos ADD COLUMN IF NOT EXISTS numero_sequencial INTEGER;
        ALTER TABLE historico_voos ADD COLUMN IF NOT EXISTS de VARCHAR(4);
        ALTER TABLE historico_voos ADD COLUMN IF NOT EXISTS para VARCHAR(4);
        ALTER TABLE historico_voos ADD COLUMN IF NOT EXISTS partida VARCHAR(5);
        ALTER TABLE historico_voos ADD COLUMN IF NOT EXISTS decolagem VARCHAR(5);
        ALTER TABLE historico_voos ADD COLUMN IF NOT EXISTS pouso VARCHAR(5);
        ALTER TABLE historico_voos ADD COLUMN IF NOT EXISTS corte VARCHAR(5);
        ALTER TABLE historico_voos ADD COLUMN IF NOT EXISTS pax INTEGER DEFAULT 0;
        ALTER TABLE historico_voos ADD COLUMN IF NOT EXISTS pc INTEGER DEFAULT 0;
        ALTER TABLE historico_voos ADD COLUMN IF NOT EXISTS canac VARCHAR(6);
        ALTER TABLE historico_voos ADD COLUMN IF NOT EXISTS funcao_piloto VARCHAR(20) DEFAULT 'P1';
        ALTER TABLE historico_voos ADD COLUMN IF NOT EXISTS horas_diurno DOUBLE PRECISION DEFAULT 0;
        ALTER TABLE historico_voos ADD COLUMN IF NOT EXISTS horas_noturno DOUBLE PRECISION DEFAULT 0;
        ALTER TABLE historico_voos ADD COLUMN IF NOT EXISTS horas_ifr DOUBLE PRECISION DEFAULT 0;
        ALTER TABLE historico_voos ADD COLUMN IF NOT EXISTS combustivel_total VARCHAR(100);
        ALTER TABLE historico_voos ADD COLUMN IF NOT EXISTS carga_total VARCHAR(100);
        ALTER TABLE historico_voos ADD COLUMN IF NOT EXISTS natureza_voo VARCHAR(50) DEFAULT 'privado';
        ALTER TABLE historico_voos ADD COLUMN IF NOT EXISTS segundo_tripulante_nome VARCHAR(255);
        ALTER TABLE historico_voos ADD COLUMN IF NOT EXISTS segundo_tripulante_canac VARCHAR(6);
        ALTER TABLE historico_voos ADD COLUMN IF NOT EXISTS segundo_tripulante_funcao VARCHAR(20);
        ALTER TABLE historico_voos ADD COLUMN IF NOT EXISTS discrepancia_status VARCHAR(50) DEFAULT 'sem_discrepancias';
        ALTER TABLE historico_voos ADD COLUMN IF NOT EXISTS discrepancia_texto TEXT;
        ALTER TABLE historico_voos ADD COLUMN IF NOT EXISTS discrepancia_detectada_por VARCHAR(255);
        ALTER TABLE historico_voos ADD COLUMN IF NOT EXISTS acao_corretiva_texto TEXT;
        ALTER TABLE historico_voos ADD COLUMN IF NOT EXISTS acao_corretiva_executante VARCHAR(255);
        ALTER TABLE historico_voos ADD COLUMN IF NOT EXISTS acao_corretiva_data VARCHAR(20);
        ALTER TABLE historico_voos ADD COLUMN IF NOT EXISTS assinatura_piloto_nome VARCHAR(255);
        ALTER TABLE historico_voos ADD COLUMN IF NOT EXISTS assinatura_piloto_canac VARCHAR(6);
        ALTER TABLE historico_voos ADD COLUMN IF NOT EXISTS assinatura_piloto_em VARCHAR(64);
        ALTER TABLE historico_voos ADD COLUMN IF NOT EXISTS assinatura_operador_nome VARCHAR(255);
        ALTER TABLE historico_voos ADD COLUMN IF NOT EXISTS assinatura_operador_perfil VARCHAR(50);
        ALTER TABLE historico_voos ADD COLUMN IF NOT EXISTS assinatura_operador_em VARCHAR(64);
        ALTER TABLE historico_voos ADD COLUMN IF NOT EXISTS retificado BOOLEAN DEFAULT FALSE;
        ALTER TABLE historico_voos ADD COLUMN IF NOT EXISTS auditoria TEXT;

        WITH max_seq AS (
          SELECT aeronave_id, COALESCE(MAX(numero_sequencial), 0) AS base_seq
          FROM historico_voos
          GROUP BY aeronave_id
        ),
        ranked AS (
          SELECT h.id, m.base_seq + ROW_NUMBER() OVER (
            PARTITION BY h.aeronave_id
            ORDER BY h.data ASC, COALESCE(h.partida, '00:00') ASC, h.created_at ASC, h.id ASC
          ) AS new_seq
          FROM historico_voos h
          JOIN max_seq m ON m.aeronave_id = h.aeronave_id
          WHERE h.numero_sequencial IS NULL
        )
        UPDATE historico_voos h
        SET numero_sequencial = r.new_seq
        FROM ranked r
        WHERE h.id = r.id;
        
        CREATE TABLE IF NOT EXISTS componentes (
          id VARCHAR(100) PRIMARY KEY,
          aeronave_id VARCHAR(100) NOT NULL,
          nome VARCHAR(255) NOT NULL,
          part_number VARCHAR(100),
          serial_number VARCHAR(100),
          limite_horas DOUBLE PRECISION DEFAULT 0,
          limite_dias INTEGER DEFAULT 0,
          horas_instalacao DOUBLE PRECISION DEFAULT 0,
          data_instalacao VARCHAR(20),
          ultima_revisao_horas DOUBLE PRECISION DEFAULT 0,
          ultima_revisao_data VARCHAR(20),
          nome_anexo VARCHAR(255),
          dados_anexo TEXT,
          anexos TEXT,
          marca VARCHAR(255),
          condicao VARCHAR(50),
          oficina_executante VARCHAR(255),
          sistema VARCHAR(50) DEFAULT 'celula',
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          CONSTRAINT fk_aeronave_comp FOREIGN KEY (aeronave_id) REFERENCES aeronaves(id) ON DELETE CASCADE
        );

        -- Garante suporte a evolução do schema caso a tabela já exista
        ALTER TABLE componentes ADD COLUMN IF NOT EXISTS nome_anexo VARCHAR(255);
        ALTER TABLE componentes ADD COLUMN IF NOT EXISTS dados_anexo TEXT;
        ALTER TABLE componentes ADD COLUMN IF NOT EXISTS anexos TEXT;
        ALTER TABLE componentes ADD COLUMN IF NOT EXISTS anexos_meta TEXT;
        ALTER TABLE componentes ADD COLUMN IF NOT EXISTS marca VARCHAR(255);
        ALTER TABLE componentes ADD COLUMN IF NOT EXISTS condicao VARCHAR(50);
        ALTER TABLE componentes ADD COLUMN IF NOT EXISTS oficina_executante VARCHAR(255);
        ALTER TABLE componentes ADD COLUMN IF NOT EXISTS sistema VARCHAR(50) DEFAULT 'celula';
        ALTER TABLE componentes ADD COLUMN IF NOT EXISTS horas_instalacao_motor DOUBLE PRECISION DEFAULT 0;
        ALTER TABLE componentes ADD COLUMN IF NOT EXISTS horas_instalacao_helice DOUBLE PRECISION DEFAULT 0;
        ALTER TABLE componentes ADD COLUMN IF NOT EXISTS historico TEXT;
        ALTER TABLE componentes ADD COLUMN IF NOT EXISTS porte_obrigatorio BOOLEAN DEFAULT FALSE;
        ALTER TABLE componentes ADD COLUMN IF NOT EXISTS porte_obrigatorio_anexos TEXT;
        
        -- Inicializa dados de migração para novos campos
        UPDATE componentes SET horas_instalacao_motor = horas_instalacao WHERE sistema = 'motor' AND (horas_instalacao_motor IS NULL OR horas_instalacao_motor = 0);
        UPDATE componentes SET horas_instalacao_helice = horas_instalacao WHERE sistema = 'helice' AND (horas_instalacao_helice IS NULL OR horas_instalacao_helice = 0);
        
        CREATE TABLE IF NOT EXISTS revisoes (
          id VARCHAR(100) PRIMARY KEY,
          aeronave_id VARCHAR(100) NOT NULL,
          componente_id VARCHAR(100),
          componentes_ids TEXT,
          inspecoes_ids TEXT,
          data VARCHAR(20) NOT NULL,
          horas_na_revisao DOUBLE PRECISION NOT NULL,
          horas_motor_na_revisao DOUBLE PRECISION DEFAULT 0,
          horas_helice_na_revisao DOUBLE PRECISION DEFAULT 0,
          oficina_executante VARCHAR(255),
          descricao TEXT,
          tipo VARCHAR(50) DEFAULT 'periodica',
          nome_anexo VARCHAR(255),
          dados_anexo TEXT,
          anexos TEXT,
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          CONSTRAINT fk_aeronave_rev FOREIGN KEY (aeronave_id) REFERENCES aeronaves(id) ON DELETE CASCADE,
          CONSTRAINT fk_componente_rev FOREIGN KEY (componente_id) REFERENCES componentes(id) ON DELETE SET NULL
        );

        ALTER TABLE revisoes ADD COLUMN IF NOT EXISTS componentes_ids TEXT;
        ALTER TABLE revisoes ADD COLUMN IF NOT EXISTS inspecoes_ids TEXT;
        ALTER TABLE revisoes ADD COLUMN IF NOT EXISTS horas_motor_na_revisao DOUBLE PRECISION DEFAULT 0;
        ALTER TABLE revisoes ADD COLUMN IF NOT EXISTS horas_helice_na_revisao DOUBLE PRECISION DEFAULT 0;
        ALTER TABLE revisoes ADD COLUMN IF NOT EXISTS oficina_executante VARCHAR(255);
        ALTER TABLE revisoes ADD COLUMN IF NOT EXISTS anexos TEXT;
        ALTER TABLE revisoes ADD COLUMN IF NOT EXISTS anexos_meta TEXT;

        CREATE TABLE IF NOT EXISTS usuarios_oficina (
          id VARCHAR(100) PRIMARY KEY,
          cliente_id VARCHAR(100) NOT NULL,
          nome VARCHAR(255) NOT NULL,
          email VARCHAR(255) UNIQUE NOT NULL,
          senha VARCHAR(255) NOT NULL,
          tipo_prazo VARCHAR(50) DEFAULT 'indeterminado',
          prazo_acesso VARCHAR(20),
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          CONSTRAINT fk_cliente_oficina FOREIGN KEY (cliente_id) REFERENCES clientes(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS usuarios_pilotos (
          id VARCHAR(100) PRIMARY KEY,
          cliente_id VARCHAR(100) NOT NULL,
          nome VARCHAR(255) NOT NULL,
          email VARCHAR(255),
          senha VARCHAR(255) NOT NULL,
          canac VARCHAR(6),
          tipo_prazo VARCHAR(50) DEFAULT 'indeterminado',
          prazo_acesso VARCHAR(20),
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          CONSTRAINT fk_cliente_piloto FOREIGN KEY (cliente_id) REFERENCES clientes(id) ON DELETE CASCADE
        );

        ALTER TABLE usuarios_pilotos ALTER COLUMN email DROP NOT NULL;
        ALTER TABLE usuarios_pilotos DROP CONSTRAINT IF EXISTS usuarios_pilotos_email_key;

        CREATE TABLE IF NOT EXISTS inspecoes_periodicas (
          id VARCHAR(100) PRIMARY KEY,
          aeronave_id VARCHAR(100) NOT NULL,
          nome VARCHAR(255) NOT NULL,
          sistema VARCHAR(50) DEFAULT 'celula',
          conteudo TEXT,
          observacao TEXT,
          limite_horas DOUBLE PRECISION DEFAULT 0,
          limite_dias INTEGER DEFAULT 0,
          data_realizacao VARCHAR(20),
          horas_celula_na_inspecao DOUBLE PRECISION DEFAULT 0,
          horas_motor_na_inspecao DOUBLE PRECISION DEFAULT 0,
          oficina_executante VARCHAR(255),
          historico TEXT,
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          CONSTRAINT fk_aeronave_insp FOREIGN KEY (aeronave_id) REFERENCES aeronaves(id) ON DELETE CASCADE
        );

        ALTER TABLE inspecoes_periodicas ADD COLUMN IF NOT EXISTS historico TEXT;
        ALTER TABLE inspecoes_periodicas ADD COLUMN IF NOT EXISTS porte_obrigatorio BOOLEAN DEFAULT FALSE;
        ALTER TABLE inspecoes_periodicas ADD COLUMN IF NOT EXISTS porte_obrigatorio_anexos TEXT;

        CREATE TABLE IF NOT EXISTS cadernetas (
          id VARCHAR(100) PRIMARY KEY,
          aeronave_id VARCHAR(100) NOT NULL,
          tipo VARCHAR(50) NOT NULL DEFAULT 'celula',
          nome VARCHAR(255) NOT NULL,
          fabricante VARCHAR(255),
          modelo VARCHAR(255),
          numero_serie VARCHAR(100),
          anexos TEXT,
          anexos_meta TEXT,
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          CONSTRAINT fk_aeronave_cad FOREIGN KEY (aeronave_id) REFERENCES aeronaves(id) ON DELETE CASCADE
        );

        ALTER TABLE cadernetas ADD COLUMN IF NOT EXISTS anexos_meta TEXT;

        -- Executa migrações automáticas de dados dos componentes para representação direta
        -- 1. Para componentes com revisões registradas (onde ultima_revisao_horas > horas_instalacao)
        UPDATE componentes 
        SET horas_instalacao = ultima_revisao_horas, ultima_revisao_horas = 0 
        WHERE ultima_revisao_horas > horas_instalacao;

        -- 2. Para componentes novos
        UPDATE componentes 
        SET ultima_revisao_horas = 0 
        WHERE condicao = 'novo' AND ultima_revisao_horas = horas_instalacao AND horas_instalacao > 0;

        -- 3. Para componentes overhaul
        UPDATE componentes 
        SET ultima_revisao_horas = horas_instalacao - ultima_revisao_horas 
        WHERE condicao = 'overhaul' AND ultima_revisao_horas > 0 AND ultima_revisao_horas <= horas_instalacao AND horas_instalacao > 0;
      `);
      console.log('Tabelas PostgreSQL inicializadas com sucesso e migração de componentes finalizada.');
      dbConnectionError = null; // Limpa qualquer erro anterior de conexão
      void backfillAllAnexosMeta();
    } catch (err: any) {
      dbConnectionError = 'Falha ao inicializar tabelas no PostgreSQL: ' + (err?.message || String(err));
      console.error(dbConnectionError, err);
    } finally {
      client.release();
    }
  }
}

// GERENCIAMENTO DE CLIENTES
export async function getClientes(): Promise<Cliente[]> {
  try {
    const p = checkPool();
    const res = await queryWithRetry(() => p.query('SELECT * FROM clientes ORDER BY nome ASC'));
    return res.rows.map(row => ({
      id: row.id,
      nome: row.nome,
      email: row.email,
      telefone: row.telefone,
      documento: row.documento,
      endereco: row.endereco || '',
      whatsapp: row.whatsapp || '',
      tipoPessoa: (row.tipo_pessoa || 'PF') as 'PF' | 'PJ',
      senha: row.senha || '',
      created_at: row.created_at
    }));
  } catch (err: any) {
    setDbConnectionError('Erro na consulta de clientes: ' + err.message);
    throw err;
  }
}

export async function addCliente(cliente: Cliente): Promise<Cliente> {
  try {
    const p = checkPool();
    const { id, nome, email, telefone, documento, endereco, whatsapp, tipoPessoa, senha } = cliente;
    await p.query(
      'INSERT INTO clientes (id, nome, email, telefone, documento, endereco, whatsapp, tipo_pessoa, senha) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)',
      [id, nome, email, telefone, documento, endereco || '', whatsapp || '', tipoPessoa || 'PF', senha || '']
    );
    return cliente;
  } catch (err: any) {
    setDbConnectionError('Erro ao adicionar cliente: ' + err.message);
    throw err;
  }
}

export async function updateCliente(cliente: Cliente): Promise<Cliente> {
  try {
    const p = checkPool();
    const { id, nome, email, telefone, documento, endereco, whatsapp, tipoPessoa, senha } = cliente;
    await p.query(
      'UPDATE clientes SET nome = $1, email = $2, telefone = $3, documento = $4, endereco = $5, whatsapp = $6, tipo_pessoa = $7, senha = $8 WHERE id = $9',
      [nome, email, telefone, documento, endereco || '', whatsapp || '', tipoPessoa || 'PF', senha || '', id]
    );
    return cliente;
  } catch (err: any) {
    setDbConnectionError('Erro ao atualizar cliente: ' + err.message);
    throw err;
  }
}

export async function deleteCliente(id: string): Promise<void> {
  try {
    const p = checkPool();
    await p.query('DELETE FROM clientes WHERE id = $1', [id]);
  } catch (err: any) {
    setDbConnectionError('Erro ao deletar cliente: ' + err.message);
    throw err;
  }
}

// GERENCIAMENTO DE AERONAVES
export async function getAeronaves(clienteId?: string): Promise<Aeronave[]> {
  try {
    const p = checkPool();
    let query = 'SELECT * FROM aeronaves';
    const params = [];
    if (clienteId) {
      query += ' WHERE cliente_id = $1';
      params.push(clienteId);
    }
    query += ' ORDER BY matricula ASC';
    const res = await queryWithRetry(() => p.query(query, params));
    return res.rows.map(row => ({
      id: row.id,
      matricula: row.matricula,
      modelo: row.modelo,
      fabricante: row.fabricante,
      ano: row.ano,
      numeroSerie: row.numero_serie || undefined,
      horasTotais: Number(row.horas_totais),
      horasMotor: Number(row.horas_motor || 0),
      horasHelice: Number(row.horas_helice || 0),
      clienteId: row.cliente_id,
      created_at: row.created_at
    }));
  } catch (err: any) {
    setDbConnectionError('Erro na consulta de aeronaves: ' + err.message);
    throw err;
  }
}

export async function getAeronaveById(id: string): Promise<Aeronave | null> {
  try {
    const p = checkPool();
    const res = await queryWithRetry(() => p.query('SELECT * FROM aeronaves WHERE id = $1', [id]));
    if (res.rows.length === 0) return null;
    const row = res.rows[0];
    return {
      id: row.id,
      matricula: row.matricula,
      modelo: row.modelo,
      fabricante: row.fabricante,
      ano: row.ano,
      numeroSerie: row.numero_serie || undefined,
      horasTotais: Number(row.horas_totais),
      horasMotor: Number(row.horas_motor || 0),
      horasHelice: Number(row.horas_helice || 0),
      clienteId: row.cliente_id,
      created_at: row.created_at
    };
  } catch (err: any) {
    setDbConnectionError('Erro ao buscar aeronave por id: ' + err.message);
    throw err;
  }
}

export async function addAeronave(aeronave: Aeronave): Promise<Aeronave> {
  try {
    const p = checkPool();
    const { id, matricula, modelo, fabricante, ano, numeroSerie, horasTotais, horasMotor, horasHelice, clienteId } = aeronave;
    await p.query(
      'INSERT INTO aeronaves (id, matricula, modelo, fabricante, ano, numero_serie, horas_totais, horas_motor, horas_helice, cliente_id) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)',
      [id, matricula, modelo, fabricante, ano, numeroSerie || null, horasTotais, horasMotor || 0, horasHelice || 0, clienteId]
    );
    return aeronave;
  } catch (err: any) {
    setDbConnectionError('Erro ao adicionar aeronave: ' + err.message);
    throw err;
  }
}

export async function updateAeronave(aeronave: Aeronave): Promise<Aeronave> {
  try {
    const p = checkPool();
    const { id, matricula, modelo, fabricante, ano, numeroSerie, horasTotais, horasMotor, horasHelice, clienteId } = aeronave;
    await p.query(
      'UPDATE aeronaves SET matricula = $1, modelo = $2, fabricante = $3, ano = $4, numero_serie = $5, horas_totais = $6, horas_motor = $7, horas_helice = $8, cliente_id = $9 WHERE id = $10',
      [matricula, modelo, fabricante, ano, numeroSerie || null, horasTotais, horasMotor || 0, horasHelice || 0, clienteId, id]
    );
    return aeronave;
  } catch (err: any) {
    setDbConnectionError('Erro ao atualizar aeronave: ' + err.message);
    throw err;
  }
}

export async function deleteAeronave(id: string): Promise<void> {
  try {
    const p = checkPool();
    await p.query('DELETE FROM aeronaves WHERE id = $1', [id]);
  } catch (err: any) {
    setDbConnectionError('Erro ao deletar aeronave: ' + err.message);
    throw err;
  }
}

function parseAuditoriaArray(raw: any): VooAuditoriaEntry[] {
  if (!raw) return [];
  try {
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((e: any) => e && e.acao && e.timestamp);
  } catch {
    return [];
  }
}

function mapHistoricoVooRow(row: any): HistoricoVoo {
  const horasVoo = Number(row.horas_voo || 0);
  const hasDiurno = row.horas_diurno !== null && row.horas_diurno !== undefined;
  const hasNoturno = row.horas_noturno !== null && row.horas_noturno !== undefined;
  return {
    id: row.id,
    aeronaveId: row.aeronave_id,
    numeroSequencial:
      row.numero_sequencial !== null && row.numero_sequencial !== undefined
        ? Number(row.numero_sequencial)
        : undefined,
    data: row.data,
    de: row.de || undefined,
    para: row.para || undefined,
    partida: row.partida || undefined,
    decolagem: row.decolagem || undefined,
    pouso: row.pouso || undefined,
    corte: row.corte || undefined,
    pax: row.pax !== null && row.pax !== undefined ? Number(row.pax) : undefined,
    pc: row.pc !== null && row.pc !== undefined ? Number(row.pc) : undefined,
    canac: row.canac || undefined,
    funcaoPiloto: row.funcao_piloto || 'P1',
    horasVoo,
    horasDiurno: hasDiurno ? Number(row.horas_diurno) : horasVoo,
    horasNoturno: hasNoturno ? Number(row.horas_noturno) : 0,
    horasIfr: row.horas_ifr !== null && row.horas_ifr !== undefined ? Number(row.horas_ifr) : 0,
    combustivelTotal: row.combustivel_total || undefined,
    cargaTotal: row.carga_total || undefined,
    naturezaVoo: (row.natureza_voo || 'privado') as HistoricoVoo['naturezaVoo'],
    segundoTripulanteNome: row.segundo_tripulante_nome || undefined,
    segundoTripulanteCanac: row.segundo_tripulante_canac || undefined,
    segundoTripulanteFuncao: row.segundo_tripulante_funcao || undefined,
    piloto: row.piloto || '',
    descricao: row.descricao || '',
    discrepanciaStatus: (row.discrepancia_status || 'sem_discrepancias') as HistoricoVoo['discrepanciaStatus'],
    discrepanciaTexto: row.discrepancia_texto || undefined,
    discrepanciaDetectadaPor: row.discrepancia_detectada_por || undefined,
    acaoCorretivaTexto: row.acao_corretiva_texto || undefined,
    acaoCorretivaExecutante: row.acao_corretiva_executante || undefined,
    acaoCorretivaData: row.acao_corretiva_data || undefined,
    assinaturaPilotoNome: row.assinatura_piloto_nome || undefined,
    assinaturaPilotoCanac: row.assinatura_piloto_canac || undefined,
    assinaturaPilotoEm: row.assinatura_piloto_em || undefined,
    assinaturaOperadorNome: row.assinatura_operador_nome || undefined,
    assinaturaOperadorPerfil: row.assinatura_operador_perfil || undefined,
    assinaturaOperadorEm: row.assinatura_operador_em || undefined,
    retificado: Boolean(row.retificado),
    auditoria: parseAuditoriaArray(row.auditoria),
    created_at: row.created_at,
  };
}

// HISTÓRICO DE VOOS (DIÁRIO DE BORDO RBAC 91)
export async function getHistoricoVoos(aeronaveId?: string): Promise<HistoricoVoo[]> {
  try {
    const p = checkPool();
    let query = 'SELECT * FROM historico_voos';
    const params: any[] = [];
    if (aeronaveId) {
      query += ' WHERE aeronave_id = $1';
      params.push(aeronaveId);
    }
    query += ' ORDER BY data DESC, numero_sequencial DESC NULLS LAST, created_at DESC';
    const res = await queryWithRetry(() => p.query(query, params));
    return res.rows.map(mapHistoricoVooRow);
  } catch (err: any) {
    setDbConnectionError('Erro na consulta de histórico de voos: ' + err.message);
    throw err;
  }
}

export async function addVoo(voo: HistoricoVoo): Promise<HistoricoVoo> {
  try {
    const p = checkPool();
    const {
      id,
      aeronaveId,
      data,
      de,
      para,
      partida,
      decolagem,
      pouso,
      corte,
      pax,
      pc,
      canac,
      funcaoPiloto,
      horasVoo,
      horasDiurno,
      horasNoturno,
      horasIfr,
      combustivelTotal,
      cargaTotal,
      naturezaVoo,
      segundoTripulanteNome,
      segundoTripulanteCanac,
      segundoTripulanteFuncao,
      piloto,
      descricao,
      discrepanciaStatus,
      discrepanciaTexto,
      discrepanciaDetectadaPor,
      assinaturaPilotoNome,
      assinaturaPilotoCanac,
      assinaturaPilotoEm,
    } = voo;

    // Idempotência para sincronização offline: evita duplicar voo ou somar horas duas vezes
    const existing = await p.query('SELECT * FROM historico_voos WHERE id = $1', [id]);
    if (existing.rows.length > 0) {
      return mapHistoricoVooRow(existing.rows[0]);
    }

    const seqRes = await p.query(
      'SELECT COALESCE(MAX(numero_sequencial), 0) + 1 AS next_seq FROM historico_voos WHERE aeronave_id = $1',
      [aeronaveId]
    );
    const numeroSequencial = Number(seqRes.rows[0]?.next_seq || 1);

    const nowIso = new Date().toISOString();
    const diurnoVal =
      horasDiurno !== undefined && horasDiurno !== null
        ? Number(horasDiurno)
        : horasNoturno !== undefined && horasNoturno !== null
        ? Math.max(0, Number((horasVoo - Number(horasNoturno)).toFixed(2)))
        : horasVoo;
    const noturnoVal =
      horasNoturno !== undefined && horasNoturno !== null ? Number(horasNoturno) : 0;
    const ifrVal = horasIfr !== undefined && horasIfr !== null ? Number(horasIfr) : 0;

    const initialAudit: VooAuditoriaEntry[] = [
      ...(Array.isArray(voo.auditoria) ? voo.auditoria : []),
    ];
    if (initialAudit.length === 0) {
      initialAudit.push({
        id: `aud_${Date.now()}_c`,
        acao: 'criacao',
        atorNome: piloto || 'Sistema',
        atorPerfil: 'piloto',
        atorDocumento: canac || undefined,
        timestamp: assinaturaPilotoEm || nowIso,
      });
      if (assinaturaPilotoEm) {
        initialAudit.push({
          id: `aud_${Date.now()}_p`,
          acao: 'assinatura_piloto',
          atorNome: assinaturaPilotoNome || piloto || 'Piloto em Comando',
          atorPerfil: 'piloto',
          atorDocumento: assinaturaPilotoCanac || canac || undefined,
          timestamp: assinaturaPilotoEm,
        });
      }
    }

    const discStatus = discrepanciaStatus || 'sem_discrepancias';
    const discDet =
      discStatus === 'com_discrepancias'
        ? discrepanciaDetectadaPor || `${piloto || 'PIC'}${canac ? ` (ANAC ${canac})` : ''}`
        : null;

    const inserted = await p.query(
      `INSERT INTO historico_voos (
        id, aeronave_id, numero_sequencial, data, de, para, partida, decolagem, pouso, corte,
        pax, pc, canac, funcao_piloto, horas_voo, horas_diurno, horas_noturno, horas_ifr,
        combustivel_total, carga_total, natureza_voo,
        segundo_tripulante_nome, segundo_tripulante_canac, segundo_tripulante_funcao,
        piloto, descricao, discrepancia_status, discrepancia_texto, discrepancia_detectada_por,
        assinatura_piloto_nome, assinatura_piloto_canac, assinatura_piloto_em,
        retificado, auditoria
      ) VALUES (
        $1, $2, $3, $4, $5, $6, $7, $8, $9, $10,
        $11, $12, $13, $14, $15, $16, $17, $18,
        $19, $20, $21,
        $22, $23, $24,
        $25, $26, $27, $28, $29,
        $30, $31, $32,
        $33, $34
      ) RETURNING *`,
      [
        id,
        aeronaveId,
        numeroSequencial,
        data,
        de || null,
        para || null,
        partida || null,
        decolagem || null,
        pouso || null,
        corte || null,
        pax !== undefined && pax !== null ? Number(pax) : 0,
        pc !== undefined && pc !== null ? Number(pc) : 0,
        canac || null,
        funcaoPiloto || 'P1',
        horasVoo,
        diurnoVal,
        noturnoVal,
        ifrVal,
        combustivelTotal || null,
        cargaTotal || null,
        naturezaVoo || 'privado',
        segundoTripulanteNome || null,
        segundoTripulanteCanac || null,
        segundoTripulanteFuncao || null,
        piloto || '',
        descricao || '',
        discStatus,
        discStatus === 'com_discrepancias' ? discrepanciaTexto || '' : null,
        discDet,
        assinaturaPilotoEm ? assinaturaPilotoNome || piloto || '' : null,
        assinaturaPilotoEm ? assinaturaPilotoCanac || canac || null : null,
        assinaturaPilotoEm || null,
        false,
        JSON.stringify(initialAudit),
      ]
    );

    // Atualizar horas totais da aeronave (Partida -> Corte aplicado para Célula, Motor e Hélice)
    await p.query(
      'UPDATE aeronaves SET horas_totais = horas_totais + $1, horas_motor = horas_motor + $1, horas_helice = horas_helice + $1 WHERE id = $2',
      [horasVoo, aeronaveId]
    );

    return mapHistoricoVooRow(inserted.rows[0]);
  } catch (err: any) {
    setDbConnectionError('Erro ao adicionar voo: ' + err.message);
    throw err;
  }
}

export async function signVooPilot(
  id: string,
  actor: { nome: string; canac?: string }
): Promise<HistoricoVoo> {
  try {
    const p = checkPool();
    const res = await p.query('SELECT * FROM historico_voos WHERE id = $1', [id]);
    if (res.rows.length === 0) {
      throw Object.assign(new Error('Registro de voo não encontrado.'), { statusCode: 404 });
    }
    const existing = mapHistoricoVooRow(res.rows[0]);
    const nowIso = new Date().toISOString();
    const nextAudit: VooAuditoriaEntry[] = [
      ...(existing.auditoria || []),
      {
        id: `aud_${Date.now()}_sig_p`,
        acao: 'assinatura_piloto',
        atorNome: actor.nome || existing.piloto || 'Piloto em Comando',
        atorPerfil: 'piloto',
        atorDocumento: actor.canac || existing.canac || undefined,
        timestamp: nowIso,
      },
    ];
    const upd = await p.query(
      `UPDATE historico_voos
       SET assinatura_piloto_nome = $1,
           assinatura_piloto_canac = $2,
           assinatura_piloto_em = $3,
           auditoria = $4
       WHERE id = $5
       RETURNING *`,
      [
        actor.nome || existing.piloto,
        actor.canac || existing.canac || null,
        nowIso,
        JSON.stringify(nextAudit),
        id,
      ]
    );
    return mapHistoricoVooRow(upd.rows[0]);
  } catch (err: any) {
    setDbConnectionError('Erro ao assinar voo pelo piloto: ' + err.message);
    throw err;
  }
}

export async function signVooOperator(
  id: string,
  actor: { nome: string; perfil: 'cliente' | 'admin'; documento?: string }
): Promise<HistoricoVoo> {
  try {
    const p = checkPool();
    const res = await p.query('SELECT * FROM historico_voos WHERE id = $1', [id]);
    if (res.rows.length === 0) {
      throw Object.assign(new Error('Registro de voo não encontrado.'), { statusCode: 404 });
    }
    const existing = mapHistoricoVooRow(res.rows[0]);
    const nowIso = new Date().toISOString();
    const nextAudit: VooAuditoriaEntry[] = [
      ...(existing.auditoria || []),
      {
        id: `aud_${Date.now()}_sig_op`,
        acao: 'assinatura_operador',
        atorNome: actor.nome || 'Operador',
        atorPerfil: actor.perfil,
        atorDocumento: actor.documento || undefined,
        timestamp: nowIso,
      },
    ];
    const upd = await p.query(
      `UPDATE historico_voos
       SET assinatura_operador_nome = $1,
           assinatura_operador_perfil = $2,
           assinatura_operador_em = $3,
           auditoria = $4
       WHERE id = $5
       RETURNING *`,
      [actor.nome || 'Operador', actor.perfil, nowIso, JSON.stringify(nextAudit), id]
    );
    return mapHistoricoVooRow(upd.rows[0]);
  } catch (err: any) {
    setDbConnectionError('Erro ao assinar voo pelo operador: ' + err.message);
    throw err;
  }
}

export async function signVoosOperatorBatch(
  aeronaveId: string,
  actor: { nome: string; perfil: 'cliente' | 'admin'; documento?: string }
): Promise<number> {
  try {
    const p = checkPool();
    const res = await p.query(
      `SELECT * FROM historico_voos
       WHERE aeronave_id = $1 AND assinatura_operador_em IS NULL`,
      [aeronaveId]
    );
    let count = 0;
    for (const row of res.rows) {
      await signVooOperator(row.id, actor);
      count++;
    }
    return count;
  } catch (err: any) {
    setDbConnectionError('Erro na assinatura em lote do operador: ' + err.message);
    throw err;
  }
}

export async function rectifyVoo(
  id: string,
  updates: Partial<HistoricoVoo> & { motivo: string },
  actor: { nome: string; perfil: 'piloto' | 'cliente' | 'oficina' | 'admin'; documento?: string }
): Promise<HistoricoVoo> {
  try {
    const p = checkPool();
    const res = await p.query('SELECT * FROM historico_voos WHERE id = $1', [id]);
    if (res.rows.length === 0) {
      throw Object.assign(new Error('Registro de voo não encontrado.'), { statusCode: 404 });
    }
    const existing = mapHistoricoVooRow(res.rows[0]);
    const motivo = String(updates.motivo || '').trim();
    if (!motivo) {
      throw Object.assign(new Error('Informe o motivo da retificação para a trilha de auditoria ANAC.'), {
        statusCode: 400,
      });
    }

    const nextVoo: HistoricoVoo = {
      ...existing,
      data: updates.data ?? existing.data,
      de: updates.de !== undefined ? updates.de : existing.de,
      para: updates.para !== undefined ? updates.para : existing.para,
      partida: updates.partida !== undefined ? updates.partida : existing.partida,
      decolagem: updates.decolagem !== undefined ? updates.decolagem : existing.decolagem,
      pouso: updates.pouso !== undefined ? updates.pouso : existing.pouso,
      corte: updates.corte !== undefined ? updates.corte : existing.corte,
      pax: updates.pax !== undefined ? Number(updates.pax) : existing.pax,
      pc: updates.pc !== undefined ? Number(updates.pc) : existing.pc,
      piloto: updates.piloto !== undefined ? updates.piloto : existing.piloto,
      canac: updates.canac !== undefined ? updates.canac : existing.canac,
      funcaoPiloto: updates.funcaoPiloto !== undefined ? updates.funcaoPiloto : existing.funcaoPiloto,
      horasVoo: updates.horasVoo !== undefined ? Number(updates.horasVoo) : existing.horasVoo,
      horasDiurno: updates.horasDiurno !== undefined ? Number(updates.horasDiurno) : existing.horasDiurno,
      horasNoturno: updates.horasNoturno !== undefined ? Number(updates.horasNoturno) : existing.horasNoturno,
      horasIfr: updates.horasIfr !== undefined ? Number(updates.horasIfr) : existing.horasIfr,
      combustivelTotal:
        updates.combustivelTotal !== undefined ? updates.combustivelTotal : existing.combustivelTotal,
      cargaTotal: updates.cargaTotal !== undefined ? updates.cargaTotal : existing.cargaTotal,
      naturezaVoo: updates.naturezaVoo !== undefined ? updates.naturezaVoo : existing.naturezaVoo,
      segundoTripulanteNome:
        updates.segundoTripulanteNome !== undefined
          ? updates.segundoTripulanteNome
          : existing.segundoTripulanteNome,
      segundoTripulanteCanac:
        updates.segundoTripulanteCanac !== undefined
          ? updates.segundoTripulanteCanac
          : existing.segundoTripulanteCanac,
      segundoTripulanteFuncao:
        updates.segundoTripulanteFuncao !== undefined
          ? updates.segundoTripulanteFuncao
          : existing.segundoTripulanteFuncao,
      descricao: updates.descricao !== undefined ? updates.descricao : existing.descricao,
      discrepanciaStatus:
        updates.discrepanciaStatus !== undefined
          ? updates.discrepanciaStatus
          : existing.discrepanciaStatus,
      discrepanciaTexto:
        updates.discrepanciaTexto !== undefined ? updates.discrepanciaTexto : existing.discrepanciaTexto,
      discrepanciaDetectadaPor:
        updates.discrepanciaDetectadaPor !== undefined
          ? updates.discrepanciaDetectadaPor
          : existing.discrepanciaDetectadaPor,
    };

    const trackedFields: (keyof HistoricoVoo)[] = [
      'data',
      'de',
      'para',
      'partida',
      'decolagem',
      'pouso',
      'corte',
      'pax',
      'pc',
      'piloto',
      'canac',
      'funcaoPiloto',
      'horasVoo',
      'horasDiurno',
      'horasNoturno',
      'horasIfr',
      'combustivelTotal',
      'cargaTotal',
      'naturezaVoo',
      'segundoTripulanteNome',
      'segundoTripulanteCanac',
      'segundoTripulanteFuncao',
      'descricao',
      'discrepanciaStatus',
      'discrepanciaTexto',
    ];
    const alteracoes: Record<string, { antes: any; depois: any }> = {};
    for (const f of trackedFields) {
      const before = existing[f] ?? '';
      const after = nextVoo[f] ?? '';
      if (String(before) !== String(after)) {
        alteracoes[f] = { antes: existing[f] ?? null, depois: nextVoo[f] ?? null };
      }
    }

    const nowIso = new Date().toISOString();
    const nextAudit: VooAuditoriaEntry[] = [
      ...(existing.auditoria || []),
      {
        id: `aud_${Date.now()}_ret`,
        acao: 'retificacao',
        atorNome: actor.nome || 'Usuário',
        atorPerfil: actor.perfil,
        atorDocumento: actor.documento || undefined,
        timestamp: nowIso,
        motivo,
        alteracoes,
      },
    ];

    const deltaHoras = Number(((nextVoo.horasVoo || 0) - (existing.horasVoo || 0)).toFixed(2));

    const upd = await p.query(
      `UPDATE historico_voos
       SET data = $1, de = $2, para = $3, partida = $4, decolagem = $5, pouso = $6, corte = $7,
           pax = $8, pc = $9, piloto = $10, canac = $11, funcao_piloto = $12,
           horas_voo = $13, horas_diurno = $14, horas_noturno = $15, horas_ifr = $16,
           combustivel_total = $17, carga_total = $18, natureza_voo = $19,
           segundo_tripulante_nome = $20, segundo_tripulante_canac = $21, segundo_tripulante_funcao = $22,
           descricao = $23, discrepancia_status = $24, discrepancia_texto = $25, discrepancia_detectada_por = $26,
           assinatura_operador_nome = NULL, assinatura_operador_perfil = NULL, assinatura_operador_em = NULL,
           retificado = TRUE, auditoria = $27
       WHERE id = $28
       RETURNING *`,
      [
        nextVoo.data,
        nextVoo.de || null,
        nextVoo.para || null,
        nextVoo.partida || null,
        nextVoo.decolagem || null,
        nextVoo.pouso || null,
        nextVoo.corte || null,
        nextVoo.pax ?? 0,
        nextVoo.pc ?? 0,
        nextVoo.piloto || '',
        nextVoo.canac || null,
        nextVoo.funcaoPiloto || 'P1',
        nextVoo.horasVoo,
        nextVoo.horasDiurno ?? nextVoo.horasVoo,
        nextVoo.horasNoturno ?? 0,
        nextVoo.horasIfr ?? 0,
        nextVoo.combustivelTotal || null,
        nextVoo.cargaTotal || null,
        nextVoo.naturezaVoo || 'privado',
        nextVoo.segundoTripulanteNome || null,
        nextVoo.segundoTripulanteCanac || null,
        nextVoo.segundoTripulanteFuncao || null,
        nextVoo.descricao || '',
        nextVoo.discrepanciaStatus || 'sem_discrepancias',
        nextVoo.discrepanciaStatus === 'com_discrepancias' ? nextVoo.discrepanciaTexto || '' : null,
        nextVoo.discrepanciaStatus === 'com_discrepancias' ? nextVoo.discrepanciaDetectadaPor || null : null,
        JSON.stringify(nextAudit),
        id,
      ]
    );

    if (deltaHoras !== 0) {
      await p.query(
        'UPDATE aeronaves SET horas_totais = GREATEST(0, horas_totais + $1), horas_motor = GREATEST(0, horas_motor + $1), horas_helice = GREATEST(0, horas_helice + $1) WHERE id = $2',
        [deltaHoras, existing.aeronaveId]
      );
    }

    return mapHistoricoVooRow(upd.rows[0]);
  } catch (err: any) {
    setDbConnectionError('Erro ao retificar voo: ' + err.message);
    throw err;
  }
}

export async function resolveDiscrepanciaVoo(
  id: string,
  corrective: { texto: string; executante: string; data: string },
  actor: { nome: string; perfil: 'piloto' | 'cliente' | 'oficina' | 'admin'; documento?: string }
): Promise<HistoricoVoo> {
  try {
    const p = checkPool();
    const res = await p.query('SELECT * FROM historico_voos WHERE id = $1', [id]);
    if (res.rows.length === 0) {
      throw Object.assign(new Error('Registro de voo não encontrado.'), { statusCode: 404 });
    }
    const existing = mapHistoricoVooRow(res.rows[0]);
    const nowIso = new Date().toISOString();
    const nextAudit: VooAuditoriaEntry[] = [
      ...(existing.auditoria || []),
      {
        id: `aud_${Date.now()}_cor`,
        acao: 'acao_corretiva',
        atorNome: actor.nome || corrective.executante || 'Oficina',
        atorPerfil: actor.perfil,
        atorDocumento: actor.documento || undefined,
        timestamp: nowIso,
        motivo: corrective.texto,
      },
    ];
    const upd = await p.query(
      `UPDATE historico_voos
       SET acao_corretiva_texto = $1,
           acao_corretiva_executante = $2,
           acao_corretiva_data = $3,
           auditoria = $4
       WHERE id = $5
       RETURNING *`,
      [
        corrective.texto,
        corrective.executante,
        corrective.data,
        JSON.stringify(nextAudit),
        id,
      ]
    );
    return mapHistoricoVooRow(upd.rows[0]);
  } catch (err: any) {
    setDbConnectionError('Erro ao registrar ação corretiva: ' + err.message);
    throw err;
  }
}

export async function deleteVoo(id: string): Promise<void> {
  try {
    const p = checkPool();
    const vooRes = await p.query(
      'SELECT aeronave_id, horas_voo, assinatura_piloto_em, assinatura_operador_em FROM historico_voos WHERE id = $1',
      [id]
    );
    if (vooRes.rows.length > 0) {
      const { aeronave_id, horas_voo, assinatura_piloto_em, assinatura_operador_em } = vooRes.rows[0];
      if (assinatura_piloto_em || assinatura_operador_em) {
        throw Object.assign(
          new Error(
            'Registros assinados no Diário de Bordo RBAC 91 não podem ser excluídos. Utilize "Retificar" para manter a trilha de auditoria.'
          ),
          { statusCode: 403 }
        );
      }
      await p.query('DELETE FROM historico_voos WHERE id = $1', [id]);
      await p.query(
        'UPDATE aeronaves SET horas_totais = GREATEST(0, horas_totais - $1), horas_motor = GREATEST(0, horas_motor - $1), horas_helice = GREATEST(0, horas_helice - $1) WHERE id = $2',
        [horas_voo, aeronave_id]
      );
    }
  } catch (err: any) {
    setDbConnectionError('Erro ao deletar voo: ' + err.message);
    throw err;
  }
}

function parseHistoricoArray(raw: any): HistoricoCumprimento[] {
  if (!raw) return [];
  try {
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((h: any) => h && (h.data || h.oficinaExecutante))
      .map((h: any) => ({
        id: h.id ? String(h.id) : undefined,
        data: h.data ? String(h.data) : '',
        horasCelula: h.horasCelula !== undefined && h.horasCelula !== null ? Number(h.horasCelula) : undefined,
        horasMotor: h.horasMotor !== undefined && h.horasMotor !== null ? Number(h.horasMotor) : undefined,
        horasHelice: h.horasHelice !== undefined && h.horasHelice !== null ? Number(h.horasHelice) : undefined,
        oficinaExecutante: h.oficinaExecutante ? String(h.oficinaExecutante) : undefined,
        origem: h.origem || undefined,
        revisaoId: h.revisaoId ? String(h.revisaoId) : undefined,
        descricao: h.descricao ? String(h.descricao) : undefined,
        registradoEm: h.registradoEm ? String(h.registradoEm) : undefined
      }));
  } catch {
    return [];
  }
}

function appendHistoricoEntry(
  existing: HistoricoCumprimento[],
  entry: HistoricoCumprimento
): HistoricoCumprimento[] {
  const cleanData = String(entry.data || '').trim();
  const cleanOficina = String(entry.oficinaExecutante || '').trim();
  if (!cleanData && !cleanOficina) return existing;

  const duplicate = existing.some(
    (h) =>
      String(h.data || '').trim() === cleanData &&
      String(h.oficinaExecutante || '').trim().toLowerCase() === cleanOficina.toLowerCase() &&
      String(h.revisaoId || '') === String(entry.revisaoId || '')
  );
  if (duplicate) return existing;

  const newItem: HistoricoCumprimento = {
    ...entry,
    id: entry.id || `hist_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    data: cleanData,
    oficinaExecutante: cleanOficina || undefined,
    registradoEm: entry.registradoEm || new Date().toISOString()
  };

  return [...existing, newItem].sort((a, b) => {
    const da = a.data || '';
    const db = b.data || '';
    if (da !== db) return db.localeCompare(da);
    return (b.registradoEm || '').localeCompare(a.registradoEm || '');
  });
}

// HELPERS DE METADADOS E STREAMING DE ANEXOS
let backfillRunning = false;

async function ensureRowAnexosMeta(
  queryRunner: { query: (sql: string, params?: any[]) => Promise<any> },
  tabela: TabelaComAnexo,
  id: string
): Promise<AnexoMetaItem[]> {
  const selectSql =
    tabela === 'cadernetas'
      ? 'SELECT anexos FROM cadernetas WHERE id = $1'
      : `SELECT nome_anexo, CASE WHEN anexos IS NULL THEN dados_anexo ELSE NULL END AS dados_anexo, anexos FROM ${tabela} WHERE id = $1`;
  const res = await queryWithRetry(() => queryRunner.query(selectSql, [id]));
  if (res.rows.length === 0) return [];
  const r = res.rows[0];
  const parsed =
    tabela === 'cadernetas'
      ? parseAnexosArray(r.anexos)
      : parseAnexosArray(r.anexos, r.nome_anexo, r.dados_anexo);
  const meta = buildAnexosMeta(parsed);
  await queryWithRetry(() =>
    queryRunner.query(`UPDATE ${tabela} SET anexos_meta = $1 WHERE id = $2`, [
      JSON.stringify(meta),
      id,
    ])
  );
  return meta;
}

async function backfillTableAnexosMeta(tabela: TabelaComAnexo): Promise<void> {
  if (!pool) return;
  const p = pool;
  const idsRes = await queryWithRetry(() =>
    p.query(`SELECT id FROM ${tabela} WHERE anexos_meta IS NULL`)
  );
  for (const row of idsRes.rows) {
    try {
      await ensureRowAnexosMeta(p, tabela, row.id);
    } catch (err: any) {
      console.warn(`Aviso no backfill anexos_meta (${tabela}/${row.id}):`, err?.message || err);
    }
  }
}

async function backfillAllAnexosMeta(): Promise<void> {
  if (backfillRunning || !pool) return;
  backfillRunning = true;
  try {
    await backfillTableAnexosMeta('revisoes');
    await backfillTableAnexosMeta('componentes');
    await backfillTableAnexosMeta('cadernetas');
  } catch (err: any) {
    console.warn('Aviso no backfill geral de anexos_meta:', err?.message || err);
  } finally {
    backfillRunning = false;
  }
}

async function resolveAnexosForSave(
  queryRunner: { query: (sql: string, params?: any[]) => Promise<any> },
  tabela: TabelaComAnexo,
  id: string | undefined,
  incomingAnexos: AnexoComponente[] | undefined,
  legacyNome?: string,
  legacyDados?: string
): Promise<AnexoComponente[]> {
  const rawList: AnexoComponente[] = Array.isArray(incomingAnexos)
    ? incomingAnexos.filter((a) => a && a.nome)
    : legacyNome && legacyDados
    ? [{ nome: legacyNome, dados: legacyDados }]
    : [];

  if (rawList.length === 0) return [];

  const needsDbLookup = Boolean(
    id &&
      rawList.some(
        (a) =>
          (!a.dados || !a.dados.startsWith('data:')) &&
          (typeof a.preserveIndex === 'number' || (a.dados && a.dados.startsWith('/api/arquivo/')))
      )
  );

  let existingList: AnexoComponente[] = [];
  if (needsDbLookup && id) {
    const sql =
      tabela === 'cadernetas'
        ? 'SELECT anexos FROM cadernetas WHERE id = $1'
        : `SELECT nome_anexo, CASE WHEN anexos IS NULL THEN dados_anexo ELSE NULL END AS dados_anexo, anexos FROM ${tabela} WHERE id = $1`;
    const res = await queryWithRetry(() => queryRunner.query(sql, [id]));
    if (res.rows.length > 0) {
      const r = res.rows[0];
      existingList =
        tabela === 'cadernetas'
          ? parseAnexosArray(r.anexos)
          : parseAnexosArray(r.anexos, r.nome_anexo, r.dados_anexo);
    }
  }

  const resolved: AnexoComponente[] = [];
  for (const item of rawList) {
    if (item.dados && item.dados.startsWith('data:')) {
      resolved.push({ nome: String(item.nome), dados: String(item.dados) });
      continue;
    }

    let idx: number | null = typeof item.preserveIndex === 'number' ? item.preserveIndex : null;
    if (idx === null && item.dados && item.dados.startsWith('/api/arquivo/')) {
      const m = /\/(\d+)$/.exec(item.dados);
      if (m) idx = parseInt(m[1], 10);
    }

    if (idx !== null && existingList[idx]) {
      resolved.push({
        nome: String(item.nome || existingList[idx].nome),
        dados: existingList[idx].dados,
      });
    } else if (item.dados && !item.dados.startsWith('/api/arquivo/')) {
      resolved.push({ nome: String(item.nome), dados: String(item.dados) });
    }
  }
  return resolved;
}

function inferMimeFromName(nome: string): string {
  const lower = (nome || '').toLowerCase();
  if (lower.endsWith('.pdf')) return 'application/pdf';
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.gif')) return 'image/gif';
  if (lower.endsWith('.svg')) return 'image/svg+xml';
  return 'application/octet-stream';
}

export async function getAnexoArquivo(
  tabela: TabelaComAnexo,
  id: string,
  index: number
): Promise<{ nome: string; mimeType: string; buffer: Buffer } | null> {
  const p = checkPool();
  const sql =
    tabela === 'cadernetas'
      ? 'SELECT anexos FROM cadernetas WHERE id = $1'
      : `SELECT nome_anexo, CASE WHEN anexos IS NULL THEN dados_anexo ELSE NULL END AS dados_anexo, anexos FROM ${tabela} WHERE id = $1`;

  const res = await queryWithRetry(() => p.query(sql, [id]));
  if (res.rows.length === 0) return null;
  const row = res.rows[0];
  const list =
    tabela === 'cadernetas'
      ? parseAnexosArray(row.anexos)
      : parseAnexosArray(row.anexos, row.nome_anexo, row.dados_anexo);

  const item = list[index];
  if (!item || !item.dados) return null;

  const dataUriMatch = /^data:([^;,]+)?(?:;[^,]*)?;base64,(.*)$/s.exec(item.dados);
  if (dataUriMatch) {
    const rawMime = (dataUriMatch[1] || '').trim();
    const mimeType =
      rawMime && rawMime !== 'application/octet-stream' ? rawMime : inferMimeFromName(item.nome);
    const buffer = Buffer.from(dataUriMatch[2], 'base64');
    return { nome: item.nome, mimeType, buffer };
  }

  return {
    nome: item.nome,
    mimeType: inferMimeFromName(item.nome),
    buffer: Buffer.from(item.dados, 'base64'),
  };
}

// COMPONENTES CONTROLADOS
export async function getComponentes(aeronaveId?: string): Promise<ComponenteControlado[]> {
  try {
    const p = checkPool();
    let query = `SELECT id, aeronave_id, nome, part_number, serial_number, limite_horas, limite_dias,
      horas_instalacao, horas_instalacao_motor, horas_instalacao_helice, data_instalacao,
      ultima_revisao_horas, ultima_revisao_data, nome_anexo,
      anexos_meta, marca, condicao, oficina_executante, sistema, historico, porte_obrigatorio, porte_obrigatorio_anexos, created_at
      FROM componentes`;
    const params: any[] = [];
    if (aeronaveId) {
      query += ' WHERE aeronave_id = $1';
      params.push(aeronaveId);
    }
    query += ' ORDER BY nome ASC';
    const res = await queryWithRetry(() => p.query(query, params));

    const results: ComponenteControlado[] = [];
    for (const row of res.rows) {
      let meta = parseAnexosMeta(row.anexos_meta);
      if (meta === null) {
        meta = await ensureRowAnexosMeta(p, 'componentes', row.id);
      }
      const anexosList = buildLightAnexos('componentes', row.id, meta);

      results.push({
        id: row.id,
        aeronaveId: row.aeronave_id,
        nome: row.nome,
        partNumber: row.part_number,
        serialNumber: row.serial_number,
        limiteHoras: Number(row.limite_horas),
        limiteDias: Number(row.limite_dias),
        horasInstalacao: Number(row.horas_instalacao),
        horasInstalacaoMotor: Number(row.horas_instalacao_motor || 0),
        horasInstalacaoHelice: Number(row.horas_instalacao_helice || 0),
        dataInstalacao: row.data_instalacao,
        ultimaRevisaoHoras: Number(row.ultima_revisao_horas),
        ultimaRevisaoData: row.ultima_revisao_data,
        nomeAnexo: undefined,
        dadosAnexo: undefined,
        anexos: anexosList,
        marca: row.marca || undefined,
        condicao: (row.condicao as 'novo' | 'overhaul') || undefined,
        oficinaExecutante: row.oficina_executante || undefined,
        sistema: (row.sistema as 'celula' | 'motor' | 'helice') || 'celula',
        historico: parseHistoricoArray(row.historico),
        porteObrigatorio: Boolean(row.porte_obrigatorio),
        porteObrigatorioAnexos: parsePorteObrigatorioAnexos(row.porte_obrigatorio_anexos),
        created_at: row.created_at
      });
    }
    return results;
  } catch (err: any) {
    setDbConnectionError('Erro na consulta de componentes: ' + err.message);
    throw err;
  }
}

export async function addComponente(comp: ComponenteControlado): Promise<ComponenteControlado> {
  try {
    const p = checkPool();
    const { id, aeronaveId, nome, partNumber, serialNumber, limiteHoras, limiteDias, horasInstalacao, horasInstalacaoMotor, horasInstalacaoHelice, dataInstalacao, ultimaRevisaoHoras, ultimaRevisaoData, nomeAnexo, dadosAnexo, anexos, marca, condicao, oficinaExecutante, sistema, historico, porteObrigatorio, porteObrigatorioAnexos } = comp;
    const anexosList = Array.isArray(anexos)
      ? anexos.filter(a => a && a.nome && a.dados && a.dados.startsWith('data:'))
      : (nomeAnexo && dadosAnexo ? [{ nome: nomeAnexo, dados: dadosAnexo }] : []);
    const primaryNome = anexosList[0]?.nome || null;
    const primaryDados = anexosList[0]?.dados || null;
    const anexosJson = anexosList.length > 0 ? JSON.stringify(anexosList) : null;
    const anexosMeta = buildAnexosMeta(anexosList);
    const anexosMetaJson = JSON.stringify(anexosMeta);
    const historicoList = parseHistoricoArray(historico);
    const historicoJson = historicoList.length > 0 ? JSON.stringify(historicoList) : null;
    const isPorteObrigatorio = Boolean(porteObrigatorio);
    const porteAnexosList = normalizePorteObrigatorioAnexos(porteObrigatorioAnexos);
    const porteAnexosJson = porteAnexosList !== null ? JSON.stringify(porteAnexosList) : null;

    await p.query(
      `INSERT INTO componentes (id, aeronave_id, nome, part_number, serial_number, limite_horas, limite_dias, horas_instalacao, horas_instalacao_motor, horas_instalacao_helice, data_instalacao, ultima_revisao_horas, ultima_revisao_data, nome_anexo, dados_anexo, anexos, anexos_meta, marca, condicao, oficina_executante, sistema, historico, porte_obrigatorio, porte_obrigatorio_anexos)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24)`,
      [id, aeronaveId, nome, partNumber, serialNumber, limiteHoras, limiteDias, horasInstalacao, horasInstalacaoMotor || 0, horasInstalacaoHelice || 0, dataInstalacao, ultimaRevisaoHoras, ultimaRevisaoData, primaryNome, primaryDados, anexosJson, anexosMetaJson, marca || null, condicao || null, oficinaExecutante || null, sistema || 'celula', historicoJson, isPorteObrigatorio, porteAnexosJson]
    );
    return {
      ...comp,
      anexos: buildLightAnexos('componentes', id, anexosMeta),
      nomeAnexo: undefined,
      dadosAnexo: undefined,
      historico: historicoList,
      porteObrigatorio: isPorteObrigatorio,
      porteObrigatorioAnexos: porteAnexosList
    };
  } catch (err: any) {
    setDbConnectionError('Erro ao adicionar componente: ' + err.message);
    throw err;
  }
}

export async function updateComponente(comp: ComponenteControlado): Promise<ComponenteControlado> {
  try {
    const p = checkPool();
    const { id, aeronaveId, nome, partNumber, serialNumber, limiteHoras, limiteDias, horasInstalacao, horasInstalacaoMotor, horasInstalacaoHelice, dataInstalacao, ultimaRevisaoHoras, ultimaRevisaoData, nomeAnexo, dadosAnexo, anexos, marca, condicao, oficinaExecutante, sistema, historico, porteObrigatorio, porteObrigatorioAnexos } = comp;
    const anexosList = await resolveAnexosForSave(p, 'componentes', id, anexos, nomeAnexo, dadosAnexo);
    const primaryNome = anexosList[0]?.nome || null;
    const primaryDados = anexosList[0]?.dados || null;
    const anexosJson = anexosList.length > 0 ? JSON.stringify(anexosList) : null;
    const anexosMeta = buildAnexosMeta(anexosList);
    const anexosMetaJson = JSON.stringify(anexosMeta);
    const isPorteObrigatorio = Boolean(porteObrigatorio);
    const porteAnexosList = normalizePorteObrigatorioAnexos(porteObrigatorioAnexos);
    const porteAnexosJson = porteAnexosList !== null ? JSON.stringify(porteAnexosList) : null;

    const existingRes = await queryWithRetry(() => p.query(
      'SELECT sistema, data_instalacao, ultima_revisao_data, horas_instalacao, horas_instalacao_motor, horas_instalacao_helice, oficina_executante, historico FROM componentes WHERE id = $1',
      [id]
    ));
    const prevRow = existingRes.rows[0];
    let historicoList = Array.isArray(historico)
      ? parseHistoricoArray(historico)
      : parseHistoricoArray(prevRow?.historico);

    if (prevRow) {
      const prevData = prevRow.ultima_revisao_data || prevRow.data_instalacao || '';
      const newData = ultimaRevisaoData || dataInstalacao || '';
      if (prevData && newData && newData > prevData) {
        const prevSis = prevRow.sistema || 'celula';
        historicoList = appendHistoricoEntry(historicoList, {
          data: prevData,
          horasCelula: Number(prevRow.horas_instalacao || 0),
          horasMotor: prevSis === 'motor' ? Number(prevRow.horas_instalacao_motor || 0) : undefined,
          horasHelice: prevSis === 'helice' ? Number(prevRow.horas_instalacao_helice || 0) : undefined,
          oficinaExecutante: prevRow.oficina_executante || undefined,
          origem: 'edicao',
          descricao: 'Cumprimento anterior'
        });
      }
    }
    const historicoJson = historicoList.length > 0 ? JSON.stringify(historicoList) : null;

    await p.query(
      `UPDATE componentes SET aeronave_id = $1, nome = $2, part_number = $3, serial_number = $4, limite_horas = $5, limite_dias = $6, horas_instalacao = $7, horas_instalacao_motor = $8, horas_instalacao_helice = $9, data_instalacao = $10, ultima_revisao_horas = $11, ultima_revisao_data = $12, nome_anexo = $13, dados_anexo = $14, anexos = $15, anexos_meta = $16, marca = $17, condicao = $18, oficina_executante = $19, sistema = $20, historico = $21, porte_obrigatorio = $22, porte_obrigatorio_anexos = $23 WHERE id = $24`,
      [aeronaveId, nome, partNumber, serialNumber, limiteHoras, limiteDias, horasInstalacao, horasInstalacaoMotor || 0, horasInstalacaoHelice || 0, dataInstalacao, ultimaRevisaoHoras, ultimaRevisaoData, primaryNome, primaryDados, anexosJson, anexosMetaJson, marca || null, condicao || null, oficinaExecutante || null, sistema || 'celula', historicoJson, isPorteObrigatorio, porteAnexosJson, id]
    );
    return {
      ...comp,
      anexos: buildLightAnexos('componentes', id, anexosMeta),
      nomeAnexo: undefined,
      dadosAnexo: undefined,
      historico: historicoList,
      porteObrigatorio: isPorteObrigatorio,
      porteObrigatorioAnexos: porteAnexosList
    };
  } catch (err: any) {
    setDbConnectionError('Erro ao atualizar componente: ' + err.message);
    throw err;
  }
}

export async function deleteComponente(id: string): Promise<void> {
  try {
    const p = checkPool();
    await p.query('DELETE FROM componentes WHERE id = $1', [id]);
  } catch (err: any) {
    setDbConnectionError('Erro ao deletar componente: ' + err.message);
    throw err;
  }
}

// LAUDOS, REVISÕES E CVA
function parsePorteObrigatorioAnexos(raw: any): string[] | null {
  if (raw === null || raw === undefined) return null;
  try {
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (Array.isArray(parsed)) {
      return Array.from(new Set(parsed.map((x) => String(x || '').trim()).filter(Boolean)));
    }
  } catch {
    return null;
  }
  return null;
}

function normalizePorteObrigatorioAnexos(raw: any): string[] | null {
  if (!Array.isArray(raw)) return null;
  return Array.from(new Set(raw.map((x) => String(x || '').trim()).filter(Boolean)));
}

function parseIdArray(raw: any): string[] {
  if (!raw) return [];
  try {
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (Array.isArray(parsed)) {
      return Array.from(new Set(parsed.map((x) => String(x || '').trim()).filter(Boolean)));
    }
  } catch {
    return [];
  }
  return [];
}

function parseAnexosArray(raw: any, legacyNome?: any, legacyDados?: any): AnexoComponente[] {
  let list: AnexoComponente[] = [];
  if (raw) {
    try {
      const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
      if (Array.isArray(parsed)) {
        list = parsed.filter((a: any) => a && a.nome && a.dados).map((a: any) => ({ nome: String(a.nome), dados: String(a.dados) }));
      }
    } catch {
      list = [];
    }
  }
  if (legacyNome && legacyDados) {
    const exists = list.some((a) => a.nome === legacyNome && a.dados === legacyDados);
    if (!exists) {
      list.unshift({ nome: String(legacyNome), dados: String(legacyDados) });
    }
  }
  return list;
}

function mapRevisaoRow(row: any, metaOverride?: AnexoMetaItem[]): RevisaoLaudo {
  const meta = metaOverride ?? parseAnexosMeta(row.anexos_meta) ?? [];
  const anexosList = buildLightAnexos('revisoes', row.id, meta);
  return {
    id: row.id,
    aeronaveId: row.aeronave_id,
    componenteId: row.componente_id || undefined,
    componentesIds: parseIdArray(row.componentes_ids),
    inspecoesIds: parseIdArray(row.inspecoes_ids),
    data: row.data,
    horasNaRevisao: Number(row.horas_na_revisao),
    horasMotorNaRevisao: row.horas_motor_na_revisao !== null && row.horas_motor_na_revisao !== undefined ? Number(row.horas_motor_na_revisao) : undefined,
    horasHeliceNaRevisao: row.horas_helice_na_revisao !== null && row.horas_helice_na_revisao !== undefined ? Number(row.horas_helice_na_revisao) : undefined,
    oficinaExecutante: row.oficina_executante || undefined,
    descricao: row.descricao,
    tipo: row.tipo as any,
    nomeAnexo: undefined,
    dadosAnexo: undefined,
    anexos: anexosList,
    created_at: row.created_at
  };
}

export async function getRevisoes(aeronaveId?: string): Promise<RevisaoLaudo[]> {
  try {
    const p = checkPool();
    let query = `SELECT id, aeronave_id, componente_id, componentes_ids, inspecoes_ids, data,
      horas_na_revisao, horas_motor_na_revisao, horas_helice_na_revisao, oficina_executante, descricao, tipo,
      anexos_meta, created_at
      FROM revisoes`;
    const params: any[] = [];
    if (aeronaveId) {
      query += ' WHERE aeronave_id = $1';
      params.push(aeronaveId);
    }
    query += ' ORDER BY data DESC, created_at DESC';
    const res = await queryWithRetry(() => p.query(query, params));
    const results: RevisaoLaudo[] = [];
    for (const row of res.rows) {
      let meta = parseAnexosMeta(row.anexos_meta);
      if (meta === null) {
        meta = await ensureRowAnexosMeta(p, 'revisoes', row.id);
      }
      results.push(mapRevisaoRow(row, meta));
    }
    return results;
  } catch (err: any) {
    setDbConnectionError('Erro na consulta de revisões: ' + err.message);
    throw err;
  }
}

export async function addRevisao(rev: RevisaoLaudo): Promise<RevisaoLaudo> {
  const p = checkPool();
  const client = await p.connect();
  try {
    const {
      id,
      aeronaveId,
      componenteId,
      componentesIds,
      inspecoesIds,
      data,
      horasNaRevisao,
      horasMotorNaRevisao,
      horasHeliceNaRevisao,
      oficinaExecutante,
      descricao,
      tipo,
      nomeAnexo,
      dadosAnexo,
      anexos
    } = rev;

    const oficinaClean = oficinaExecutante ? String(oficinaExecutante).trim() : '';

    const compIdsList = Array.from(
      new Set([
        ...(Array.isArray(componentesIds) ? componentesIds : []),
        ...(componenteId ? [componenteId] : []),
      ].map((x) => String(x || '').trim()).filter(Boolean))
    );
    const inspIdsList = Array.from(
      new Set((Array.isArray(inspecoesIds) ? inspecoesIds : []).map((x) => String(x || '').trim()).filter(Boolean))
    );

    const revAnexosList = parseAnexosArray(anexos, nomeAnexo, dadosAnexo);
    const primaryRevNome = revAnexosList[0]?.nome || null;
    const primaryRevDados = revAnexosList[0]?.dados || null;
    const revAnexosJson = revAnexosList.length > 0 ? JSON.stringify(revAnexosList) : null;
    const revAnexosMeta = buildAnexosMeta(revAnexosList);
    const revAnexosMetaJson = JSON.stringify(revAnexosMeta);

    await client.query('BEGIN');

    const aeroRes = await client.query('SELECT horas_totais, horas_motor, horas_helice FROM aeronaves WHERE id = $1', [aeronaveId]);
    const aeroRow = aeroRes.rows[0];
    const horasCelulaAtual = Number(horasNaRevisao ?? aeroRow?.horas_totais ?? 0);
    const horasMotorAtual = Number(
      horasMotorNaRevisao !== undefined
        ? horasMotorNaRevisao
        : tipo === 'cva'
        ? (aeroRow?.horas_motor ?? horasCelulaAtual)
        : horasCelulaAtual
    );
    const horasHeliceAtual = Number(
      horasHeliceNaRevisao !== undefined
        ? horasHeliceNaRevisao
        : tipo === 'cva'
        ? (aeroRow?.horas_helice ?? horasCelulaAtual)
        : horasCelulaAtual
    );

    await client.query(
      `INSERT INTO revisoes (id, aeronave_id, componente_id, componentes_ids, inspecoes_ids, data, horas_na_revisao, horas_motor_na_revisao, horas_helice_na_revisao, oficina_executante, descricao, tipo, nome_anexo, dados_anexo, anexos, anexos_meta)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)`,
      [
        id,
        aeronaveId,
        componenteId || null,
        compIdsList.length > 0 ? JSON.stringify(compIdsList) : null,
        inspIdsList.length > 0 ? JSON.stringify(inspIdsList) : null,
        data,
        horasCelulaAtual,
        horasMotorAtual,
        horasHeliceAtual,
        oficinaClean || null,
        descricao,
        tipo,
        primaryRevNome,
        primaryRevDados,
        revAnexosJson,
        revAnexosMetaJson
      ]
    );

    // Atualiza cumprimento de todos os componentes selecionados preservando o histórico anterior
    // (anexos da revisão/CVA permanecem na tabela revisoes e são exibidos dinamicamente no componente)
    for (const targetCompId of compIdsList) {
      const compRes = await client.query(
        `SELECT sistema, data_instalacao, ultima_revisao_data, horas_instalacao, horas_instalacao_motor,
                horas_instalacao_helice, oficina_executante, historico
         FROM componentes WHERE id = $1`,
        [targetCompId]
      );
      if (compRes.rows.length === 0) continue;
      const compRow = compRes.rows[0];
      const sistemaComp = compRow?.sistema || 'celula';
      const horasAeroCelula = aeroRow ? Number(aeroRow.horas_totais || horasCelulaAtual) : horasCelulaAtual;

      let histList = parseHistoricoArray(compRow?.historico);
      const prevData = compRow?.ultima_revisao_data || compRow?.data_instalacao || '';
      const prevOficina = compRow?.oficina_executante ? String(compRow.oficina_executante).trim() : '';
      if (prevData || prevOficina) {
        histList = appendHistoricoEntry(histList, {
          data: prevData,
          horasCelula: Number(compRow?.horas_instalacao || 0),
          horasMotor: sistemaComp === 'motor' ? Number(compRow?.horas_instalacao_motor || 0) : undefined,
          horasHelice: sistemaComp === 'helice' ? Number(compRow?.horas_instalacao_helice || 0) : undefined,
          oficinaExecutante: prevOficina || undefined,
          origem: 'cadastro',
          descricao: prevData === compRow?.data_instalacao ? 'Registro / instalação anterior' : 'Revisão / cumprimento anterior'
        });
      }
      const histJson = histList.length > 0 ? JSON.stringify(histList) : null;
      const nextOficina = oficinaClean || prevOficina || null;

      if (sistemaComp === 'motor') {
        await client.query(
          `UPDATE componentes
           SET horas_instalacao = $1, horas_instalacao_motor = $2, ultima_revisao_horas = 0, ultima_revisao_data = $3,
               oficina_executante = $4, historico = $5
           WHERE id = $6`,
          [tipo === 'cva' ? horasCelulaAtual : horasAeroCelula, horasMotorAtual, data, nextOficina, histJson, targetCompId]
        );
      } else if (sistemaComp === 'helice') {
        await client.query(
          `UPDATE componentes
           SET horas_instalacao = $1, horas_instalacao_helice = $2, ultima_revisao_horas = 0, ultima_revisao_data = $3,
               oficina_executante = $4, historico = $5
           WHERE id = $6`,
          [tipo === 'cva' ? horasCelulaAtual : horasAeroCelula, horasHeliceAtual, data, nextOficina, histJson, targetCompId]
        );
      } else {
        await client.query(
          `UPDATE componentes
           SET horas_instalacao = $1, ultima_revisao_horas = 0, ultima_revisao_data = $2,
               oficina_executante = $3, historico = $4
           WHERE id = $5`,
          [horasCelulaAtual, data, nextOficina, histJson, targetCompId]
        );
      }
    }

    // Atualiza cumprimento de todas as inspeções periódicas selecionadas preservando o histórico anterior
    for (const targetInspId of inspIdsList) {
      const inspRes = await client.query(
        'SELECT sistema, data_realizacao, horas_celula_na_inspecao, horas_motor_na_inspecao, oficina_executante, historico FROM inspecoes_periodicas WHERE id = $1',
        [targetInspId]
      );
      if (inspRes.rows.length === 0) continue;
      const inspRow = inspRes.rows[0];
      let inspHist = parseHistoricoArray(inspRow?.historico);
      const prevInspData = inspRow?.data_realizacao || '';
      const prevInspOficina = inspRow?.oficina_executante ? String(inspRow.oficina_executante).trim() : '';
      if (prevInspData || prevInspOficina) {
        inspHist = appendHistoricoEntry(inspHist, {
          data: prevInspData,
          horasCelula: Number(inspRow?.horas_celula_na_inspecao || 0),
          horasMotor: inspRow?.sistema === 'motor' ? Number(inspRow?.horas_motor_na_inspecao || 0) : undefined,
          oficinaExecutante: prevInspOficina || undefined,
          origem: 'cadastro',
          descricao: 'Cumprimento anterior'
        });
      }
      const inspHistJson = inspHist.length > 0 ? JSON.stringify(inspHist) : null;
      const nextInspOficina = oficinaClean || prevInspOficina || null;

      await client.query(
        `UPDATE inspecoes_periodicas
         SET data_realizacao = $1,
             horas_celula_na_inspecao = $2,
             horas_motor_na_inspecao = CASE WHEN sistema = 'motor' THEN $3::double precision ELSE 0::double precision END,
             oficina_executante = $4,
             historico = $5
         WHERE id = $6`,
        [data, horasCelulaAtual, horasMotorAtual, nextInspOficina, inspHistJson, targetInspId]
      );
    }

    await client.query('COMMIT');

    return {
      ...rev,
      componentesIds: compIdsList,
      inspecoesIds: inspIdsList,
      horasNaRevisao: horasCelulaAtual,
      horasMotorNaRevisao: horasMotorAtual,
      horasHeliceNaRevisao: horasHeliceAtual,
      oficinaExecutante: oficinaClean || undefined,
      nomeAnexo: undefined,
      dadosAnexo: undefined,
      anexos: buildLightAnexos('revisoes', id, revAnexosMeta)
    };
  } catch (err: any) {
    await client.query('ROLLBACK').catch(() => {});
    setDbConnectionError('Erro ao adicionar revisão: ' + err.message);
    throw err;
  } finally {
    client.release();
  }
}

export async function updateRevisaoOficina(
  revisaoId: string,
  oficinaExecutante: string
): Promise<RevisaoLaudo> {
  const p = checkPool();
  const client = await p.connect();
  try {
    const oficinaClean = String(oficinaExecutante || '').trim();
    if (!oficinaClean) {
      throw new Error('Informe o nome da oficina executante.');
    }

    await client.query('BEGIN');

    const revRes = await client.query(
      'SELECT id, aeronave_id, componente_id, componentes_ids, inspecoes_ids, data, horas_na_revisao, horas_motor_na_revisao, horas_helice_na_revisao, oficina_executante, descricao, tipo, anexos_meta, created_at FROM revisoes WHERE id = $1',
      [revisaoId]
    );
    if (revRes.rows.length === 0) {
      throw new Error('Registro de revisão/CVA não encontrado.');
    }
    const revRow = revRes.rows[0];
    const prevRevOficina = revRow.oficina_executante ? String(revRow.oficina_executante).trim() : '';

    const updRes = await client.query(
      'UPDATE revisoes SET oficina_executante = $1 WHERE id = $2 RETURNING id, aeronave_id, componente_id, componentes_ids, inspecoes_ids, data, horas_na_revisao, horas_motor_na_revisao, horas_helice_na_revisao, oficina_executante, descricao, tipo, anexos_meta, created_at',
      [oficinaClean, revisaoId]
    );

    const linkedCompIds = Array.from(
      new Set([
        ...parseIdArray(revRow.componentes_ids),
        ...(revRow.componente_id ? [String(revRow.componente_id)] : []),
      ])
    );
    const linkedInspIds = parseIdArray(revRow.inspecoes_ids);

    for (const compId of linkedCompIds) {
      const compRes = await client.query(
        `SELECT sistema, data_instalacao, ultima_revisao_data, horas_instalacao, horas_instalacao_motor,
                horas_instalacao_helice, oficina_executante, historico
         FROM componentes WHERE id = $1`,
        [compId]
      );
      if (compRes.rows.length === 0) continue;
      const compRow = compRes.rows[0];
      const sis = compRow.sistema || 'celula';
      let histList = parseHistoricoArray(compRow.historico);

      // Se esta revisão/CVA ainda não tinha oficina cadastrada e o componente não tinha histórico pré-CVA gravado,
      // preserva no histórico os dados anteriores (ex: data de instalação 18/12/2025 + oficina "Master")
      if (!prevRevOficina) {
        const currentOficina = compRow.oficina_executante ? String(compRow.oficina_executante).trim() : '';
        const prevDateBeforeCva =
          compRow.ultima_revisao_data && compRow.ultima_revisao_data !== revRow.data
            ? compRow.ultima_revisao_data
            : compRow.data_instalacao && compRow.data_instalacao !== revRow.data
            ? compRow.data_instalacao
            : '';

        if (
          (currentOficina && currentOficina.toLowerCase() !== oficinaClean.toLowerCase()) ||
          (prevDateBeforeCva && histList.length === 0)
        ) {
          histList = appendHistoricoEntry(histList, {
            data: prevDateBeforeCva,
            horasCelula: Number(compRow.horas_instalacao || 0),
            horasMotor: sis === 'motor' ? Number(compRow.horas_instalacao_motor || 0) : undefined,
            horasHelice: sis === 'helice' ? Number(compRow.horas_instalacao_helice || 0) : undefined,
            oficinaExecutante: currentOficina || undefined,
            origem: 'cadastro',
            descricao: revRow.tipo === 'cva' ? 'Registro anterior ao CVA' : 'Registro anterior à revisão'
          });
        }
      }

      const nextData = revRow.data || compRow.ultima_revisao_data || compRow.data_instalacao || '';
      await client.query(
        `UPDATE componentes
         SET oficina_executante = $1,
             ultima_revisao_data = $2,
             historico = $3
         WHERE id = $4`,
        [oficinaClean, nextData, histList.length > 0 ? JSON.stringify(histList) : null, compId]
      );
    }

    for (const inspId of linkedInspIds) {
      const inspRes = await client.query(
        `SELECT sistema, data_realizacao, horas_celula_na_inspecao, horas_motor_na_inspecao,
                oficina_executante, historico
         FROM inspecoes_periodicas WHERE id = $1`,
        [inspId]
      );
      if (inspRes.rows.length === 0) continue;
      const inspRow = inspRes.rows[0];
      let inspHist = parseHistoricoArray(inspRow.historico);

      if (!prevRevOficina) {
        const currentInspOficina = inspRow.oficina_executante ? String(inspRow.oficina_executante).trim() : '';
        const prevInspDateBeforeCva =
          inspRow.data_realizacao && inspRow.data_realizacao !== revRow.data
            ? inspRow.data_realizacao
            : '';
        const alreadyHasWorkshopInHist =
          currentInspOficina &&
          inspHist.some(
            (h) => (h.oficinaExecutante || '').trim().toLowerCase() === currentInspOficina.toLowerCase()
          );

        if (
          prevInspDateBeforeCva ||
          (currentInspOficina &&
            currentInspOficina.toLowerCase() !== oficinaClean.toLowerCase() &&
            !alreadyHasWorkshopInHist)
        ) {
          inspHist = appendHistoricoEntry(inspHist, {
            data: prevInspDateBeforeCva,
            horasCelula: Number(inspRow.horas_celula_na_inspecao || 0),
            horasMotor: inspRow.sistema === 'motor' ? Number(inspRow.horas_motor_na_inspecao || 0) : undefined,
            oficinaExecutante: currentInspOficina || undefined,
            origem: 'cadastro',
            descricao: prevInspDateBeforeCva
              ? 'Cumprimento anterior ao CVA'
              : 'Oficina de cumprimento anterior ao CVA'
          });
        }
      }

      const nextInspData = revRow.data || inspRow.data_realizacao || '';
      await client.query(
        `UPDATE inspecoes_periodicas
         SET oficina_executante = $1,
             data_realizacao = $2,
             historico = $3
         WHERE id = $4`,
        [oficinaClean, nextInspData, inspHist.length > 0 ? JSON.stringify(inspHist) : null, inspId]
      );
    }

    await client.query('COMMIT');
    const updatedRow = updRes.rows[0];
    let meta = parseAnexosMeta(updatedRow.anexos_meta);
    if (meta === null) {
      meta = await ensureRowAnexosMeta(p, 'revisoes', revisaoId);
    }
    return mapRevisaoRow(updatedRow, meta);
  } catch (err: any) {
    await client.query('ROLLBACK').catch(() => {});
    setDbConnectionError('Erro ao atualizar oficina executante: ' + err.message);
    throw err;
  } finally {
    client.release();
  }
}

export async function appendAnexosRevisao(revisaoId: string, novosAnexos: AnexoComponente[]): Promise<RevisaoLaudo> {
  const p = checkPool();
  const client = await p.connect();
  try {
    const cleanNovos = Array.isArray(novosAnexos)
      ? novosAnexos.filter((a) => a && a.nome && a.dados).map((a) => ({ nome: String(a.nome), dados: String(a.dados) }))
      : [];

    if (cleanNovos.length === 0) {
      throw new Error('Nenhum arquivo PDF válido enviado.');
    }

    await client.query('BEGIN');

    const revRes = await client.query('SELECT * FROM revisoes WHERE id = $1', [revisaoId]);
    if (revRes.rows.length === 0) {
      throw new Error('Registro de revisão/CVA não encontrado.');
    }
    const row = revRes.rows[0];
    const anexosList = parseAnexosArray(row.anexos, row.nome_anexo, row.dados_anexo);

    for (const novo of cleanNovos) {
      const exists = anexosList.some((a) => a.nome === novo.nome && a.dados === novo.dados);
      if (!exists) {
        anexosList.push(novo);
      }
    }

    const primaryNome = row.nome_anexo || anexosList[0]?.nome || null;
    const primaryDados = row.dados_anexo || anexosList[0]?.dados || null;
    const anexosJson = JSON.stringify(anexosList);
    const meta = buildAnexosMeta(anexosList);
    const metaJson = JSON.stringify(meta);

    const updRes = await client.query(
      `UPDATE revisoes
       SET anexos = $1,
           anexos_meta = $2,
           nome_anexo = COALESCE(nome_anexo, $3),
           dados_anexo = COALESCE(dados_anexo, $4)
       WHERE id = $5
       RETURNING id, aeronave_id, componente_id, componentes_ids, inspecoes_ids, data, horas_na_revisao, horas_motor_na_revisao, horas_helice_na_revisao, oficina_executante, descricao, tipo, anexos_meta, created_at`,
      [anexosJson, metaJson, primaryNome, primaryDados, revisaoId]
    );

    await client.query('COMMIT');
    return mapRevisaoRow(updRes.rows[0], meta);
  } catch (err: any) {
    await client.query('ROLLBACK').catch(() => {});
    setDbConnectionError('Erro ao anexar PDF na revisão/CVA: ' + err.message);
    throw err;
  } finally {
    client.release();
  }
}

export async function deleteRevisao(id: string): Promise<void> {
  try {
    const p = checkPool();
    await p.query('DELETE FROM revisoes WHERE id = $1', [id]);
  } catch (err: any) {
    setDbConnectionError('Erro ao deletar revisão: ' + err.message);
    throw err;
  }
}

// GERENCIAMENTO DE USUÁRIOS DE OFICINA (ACESSO À DOCUMENTAÇÃO)
export async function getUsuariosOficina(clienteId: string): Promise<UsuarioOficina[]> {
  try {
    const p = checkPool();
    const res = await queryWithRetry(() => p.query('SELECT * FROM usuarios_oficina WHERE cliente_id = $1 ORDER BY nome ASC', [clienteId]));
    return res.rows.map(row => ({
      id: row.id,
      clienteId: row.cliente_id,
      nome: row.nome,
      email: row.email,
      senha: row.senha,
      tipoPrazo: row.tipo_prazo as 'indeterminado' | 'determinado',
      prazoAcesso: row.prazo_acesso || undefined,
      created_at: row.created_at
    }));
  } catch (err: any) {
    setDbConnectionError('Erro ao consultar usuários de oficina: ' + err.message);
    throw err;
  }
}

export async function getUsuarioOficinaByEmail(email: string): Promise<UsuarioOficina | null> {
  try {
    const p = checkPool();
    const res = await queryWithRetry(() => p.query('SELECT * FROM usuarios_oficina WHERE LOWER(email) = $1', [email.toLowerCase().trim()]));
    if (res.rows.length === 0) return null;
    const row = res.rows[0];
    return {
      id: row.id,
      clienteId: row.cliente_id,
      nome: row.nome,
      email: row.email,
      senha: row.senha,
      tipoPrazo: row.tipo_prazo as 'indeterminado' | 'determinado',
      prazoAcesso: row.prazo_acesso || undefined,
      created_at: row.created_at
    };
  } catch (err: any) {
    setDbConnectionError('Erro ao buscar usuário de oficina por e-mail: ' + err.message);
    throw err;
  }
}

export async function addUsuarioOficina(usuario: UsuarioOficina): Promise<UsuarioOficina> {
  try {
    const p = checkPool();
    const { id, clienteId, nome, email, senha, tipoPrazo, prazoAcesso } = usuario;
    await p.query(
      'INSERT INTO usuarios_oficina (id, cliente_id, nome, email, senha, tipo_prazo, prazo_acesso) VALUES ($1, $2, $3, $4, $5, $6, $7)',
      [id, clienteId, nome, email.toLowerCase().trim(), senha, tipoPrazo, prazoAcesso || null]
    );
    return usuario;
  } catch (err: any) {
    setDbConnectionError('Erro ao adicionar usuário de oficina: ' + err.message);
    throw err;
  }
}

export async function updateUsuarioOficina(usuario: UsuarioOficina): Promise<UsuarioOficina> {
  try {
    const p = checkPool();
    const { id, nome, email, senha, tipoPrazo, prazoAcesso } = usuario;
    await p.query(
      'UPDATE usuarios_oficina SET nome = $1, email = $2, senha = $3, tipo_prazo = $4, prazo_acesso = $5 WHERE id = $6',
      [nome, email.toLowerCase().trim(), senha, tipoPrazo, prazoAcesso || null, id]
    );
    return usuario;
  } catch (err: any) {
    setDbConnectionError('Erro ao atualizar usuário de oficina: ' + err.message);
    throw err;
  }
}

export async function deleteUsuarioOficina(id: string): Promise<void> {
  try {
    const p = checkPool();
    await p.query('DELETE FROM usuarios_oficina WHERE id = $1', [id]);
  } catch (err: any) {
    setDbConnectionError('Erro ao deletar usuário de oficina: ' + err.message);
    throw err;
  }
}

// GERENCIAMENTO DE PILOTOS (ACESSO EXCLUSIVO AO DIÁRIO DE BORDO)
export async function getUsuariosPilotos(clienteId: string): Promise<UsuarioPiloto[]> {
  try {
    const p = checkPool();
    const res = await queryWithRetry(() => p.query('SELECT * FROM usuarios_pilotos WHERE cliente_id = $1 ORDER BY nome ASC', [clienteId]));
    return res.rows.map(row => ({
      id: row.id,
      clienteId: row.cliente_id,
      nome: row.nome,
      email: row.email || undefined,
      senha: row.senha,
      canac: row.canac || '',
      tipoPrazo: row.tipo_prazo as 'indeterminado' | 'determinado',
      prazoAcesso: row.prazo_acesso || undefined,
      created_at: row.created_at
    }));
  } catch (err: any) {
    setDbConnectionError('Erro ao consultar pilotos: ' + err.message);
    throw err;
  }
}

export async function getUsuarioPilotoByEmail(email: string): Promise<UsuarioPiloto | null> {
  try {
    const clean = email.toLowerCase().trim();
    if (!clean) return null;
    const p = checkPool();
    const res = await queryWithRetry(() => p.query('SELECT * FROM usuarios_pilotos WHERE LOWER(email) = $1', [clean]));
    if (res.rows.length === 0) return null;
    const row = res.rows[0];
    return {
      id: row.id,
      clienteId: row.cliente_id,
      nome: row.nome,
      email: row.email || undefined,
      senha: row.senha,
      canac: row.canac || '',
      tipoPrazo: row.tipo_prazo as 'indeterminado' | 'determinado',
      prazoAcesso: row.prazo_acesso || undefined,
      created_at: row.created_at
    };
  } catch (err: any) {
    setDbConnectionError('Erro ao buscar piloto por e-mail: ' + err.message);
    throw err;
  }
}

export async function getUsuarioPilotoByCanac(canac: string): Promise<UsuarioPiloto | null> {
  try {
    const clean = String(canac || '').replace(/\D/g, '').slice(0, 6);
    if (!clean) return null;
    const p = checkPool();
    const res = await queryWithRetry(() => p.query('SELECT * FROM usuarios_pilotos WHERE canac = $1', [clean]));
    if (res.rows.length === 0) return null;
    const row = res.rows[0];
    return {
      id: row.id,
      clienteId: row.cliente_id,
      nome: row.nome,
      email: row.email || undefined,
      senha: row.senha,
      canac: row.canac || '',
      tipoPrazo: row.tipo_prazo as 'indeterminado' | 'determinado',
      prazoAcesso: row.prazo_acesso || undefined,
      created_at: row.created_at
    };
  } catch (err: any) {
    setDbConnectionError('Erro ao buscar piloto por código ANAC: ' + err.message);
    throw err;
  }
}

export async function addUsuarioPiloto(usuario: UsuarioPiloto): Promise<UsuarioPiloto> {
  try {
    const p = checkPool();
    const { id, clienteId, nome, email, senha, canac, tipoPrazo, prazoAcesso } = usuario;
    const normalizedEmail = email && email.trim() ? email.toLowerCase().trim() : null;
    const normalizedCanac = String(canac || '').replace(/\D/g, '').slice(0, 6);
    await p.query(
      'INSERT INTO usuarios_pilotos (id, cliente_id, nome, email, senha, canac, tipo_prazo, prazo_acesso) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)',
      [id, clienteId, nome, normalizedEmail, senha, normalizedCanac || null, tipoPrazo, prazoAcesso || null]
    );
    return { ...usuario, email: normalizedEmail || undefined, canac: normalizedCanac };
  } catch (err: any) {
    setDbConnectionError('Erro ao adicionar piloto: ' + err.message);
    throw err;
  }
}

export async function updateUsuarioPiloto(usuario: UsuarioPiloto): Promise<UsuarioPiloto> {
  try {
    const p = checkPool();
    const { id, nome, email, senha, canac, tipoPrazo, prazoAcesso } = usuario;
    const normalizedEmail = email && email.trim() ? email.toLowerCase().trim() : null;
    const normalizedCanac = String(canac || '').replace(/\D/g, '').slice(0, 6);
    await p.query(
      'UPDATE usuarios_pilotos SET nome = $1, email = $2, senha = $3, canac = $4, tipo_prazo = $5, prazo_acesso = $6 WHERE id = $7',
      [nome, normalizedEmail, senha, normalizedCanac || null, tipoPrazo, prazoAcesso || null, id]
    );
    return { ...usuario, email: normalizedEmail || undefined, canac: normalizedCanac };
  } catch (err: any) {
    setDbConnectionError('Erro ao atualizar piloto: ' + err.message);
    throw err;
  }
}

export async function deleteUsuarioPiloto(id: string): Promise<void> {
  try {
    const p = checkPool();
    await p.query('DELETE FROM usuarios_pilotos WHERE id = $1', [id]);
  } catch (err: any) {
    setDbConnectionError('Erro ao deletar piloto: ' + err.message);
    throw err;
  }
}

// INSPEÇÕES PERIÓDICAS
export async function getInspecoesPeriodicas(aeronaveId?: string): Promise<InspecaoPeriodica[]> {
  try {
    const p = checkPool();
    let query = 'SELECT * FROM inspecoes_periodicas';
    const params: any[] = [];
    if (aeronaveId) {
      query += ' WHERE aeronave_id = $1';
      params.push(aeronaveId);
    }
    query += ' ORDER BY nome ASC';
    const res = await queryWithRetry(() => p.query(query, params));
    return res.rows.map(row => ({
      id: row.id,
      aeronaveId: row.aeronave_id,
      nome: row.nome,
      sistema: (row.sistema as 'celula' | 'motor') || 'celula',
      conteudo: row.conteudo || '',
      observacao: row.observacao || undefined,
      limiteHoras: Number(row.limite_horas || 0),
      limiteDias: Number(row.limite_dias || 0),
      dataRealizacao: row.data_realizacao || '',
      horasCelulaNaInspecao: Number(row.horas_celula_na_inspecao || 0),
      horasMotorNaInspecao: row.horas_motor_na_inspecao !== null && row.horas_motor_na_inspecao !== undefined ? Number(row.horas_motor_na_inspecao) : 0,
      oficinaExecutante: row.oficina_executante || undefined,
      historico: parseHistoricoArray(row.historico),
      porteObrigatorio: Boolean(row.porte_obrigatorio),
      porteObrigatorioAnexos: parsePorteObrigatorioAnexos(row.porte_obrigatorio_anexos),
      created_at: row.created_at
    }));
  } catch (err: any) {
    setDbConnectionError('Erro na consulta de inspeções periódicas: ' + err.message);
    throw err;
  }
}

export async function addInspecaoPeriodica(insp: InspecaoPeriodica): Promise<InspecaoPeriodica> {
  try {
    const p = checkPool();
    const {
      id,
      aeronaveId,
      nome,
      sistema,
      conteudo,
      observacao,
      limiteHoras,
      limiteDias,
      dataRealizacao,
      horasCelulaNaInspecao,
      horasMotorNaInspecao,
      oficinaExecutante,
      historico,
      porteObrigatorio,
      porteObrigatorioAnexos
    } = insp;

    const historicoList = parseHistoricoArray(historico);
    const historicoJson = historicoList.length > 0 ? JSON.stringify(historicoList) : null;
    const isPorteObrigatorio = Boolean(porteObrigatorio);
    const porteAnexosList = normalizePorteObrigatorioAnexos(porteObrigatorioAnexos);
    const porteAnexosJson = porteAnexosList !== null ? JSON.stringify(porteAnexosList) : null;

    await p.query(
      `INSERT INTO inspecoes_periodicas (id, aeronave_id, nome, sistema, conteudo, observacao, limite_horas, limite_dias, data_realizacao, horas_celula_na_inspecao, horas_motor_na_inspecao, oficina_executante, historico, porte_obrigatorio, porte_obrigatorio_anexos)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)`,
      [
        id,
        aeronaveId,
        nome,
        sistema || 'celula',
        conteudo || '',
        observacao || null,
        limiteHoras || 0,
        limiteDias || 0,
        dataRealizacao || '',
        horasCelulaNaInspecao || 0,
        sistema === 'motor' ? (horasMotorNaInspecao || 0) : 0,
        oficinaExecutante || null,
        historicoJson,
        isPorteObrigatorio,
        porteAnexosJson
      ]
    );
    return { ...insp, historico: historicoList, porteObrigatorio: isPorteObrigatorio, porteObrigatorioAnexos: porteAnexosList };
  } catch (err: any) {
    setDbConnectionError('Erro ao adicionar inspeção periódica: ' + err.message);
    throw err;
  }
}

export async function updateInspecaoPeriodica(insp: InspecaoPeriodica): Promise<InspecaoPeriodica> {
  try {
    const p = checkPool();
    const {
      id,
      aeronaveId,
      nome,
      sistema,
      conteudo,
      observacao,
      limiteHoras,
      limiteDias,
      dataRealizacao,
      horasCelulaNaInspecao,
      horasMotorNaInspecao,
      oficinaExecutante,
      historico,
      porteObrigatorio,
      porteObrigatorioAnexos
    } = insp;

    const existingRes = await p.query(
      'SELECT sistema, data_realizacao, horas_celula_na_inspecao, horas_motor_na_inspecao, oficina_executante, historico FROM inspecoes_periodicas WHERE id = $1',
      [id]
    );
    const prevRow = existingRes.rows[0];
    let historicoList = Array.isArray(historico)
      ? parseHistoricoArray(historico)
      : parseHistoricoArray(prevRow?.historico);

    if (prevRow) {
      const prevData = prevRow.data_realizacao || '';
      const newData = dataRealizacao || '';
      if (prevData && newData && newData > prevData) {
        historicoList = appendHistoricoEntry(historicoList, {
          data: prevData,
          horasCelula: Number(prevRow.horas_celula_na_inspecao || 0),
          horasMotor: prevRow.sistema === 'motor' ? Number(prevRow.horas_motor_na_inspecao || 0) : undefined,
          oficinaExecutante: prevRow.oficina_executante || undefined,
          origem: 'edicao',
          descricao: 'Cumprimento anterior'
        });
      }
    }
    const historicoJson = historicoList.length > 0 ? JSON.stringify(historicoList) : null;
    const isPorteObrigatorio = Boolean(porteObrigatorio);
    const porteAnexosList = normalizePorteObrigatorioAnexos(porteObrigatorioAnexos);
    const porteAnexosJson = porteAnexosList !== null ? JSON.stringify(porteAnexosList) : null;

    await p.query(
      `UPDATE inspecoes_periodicas SET aeronave_id = $1, nome = $2, sistema = $3, conteudo = $4, observacao = $5, limite_horas = $6, limite_dias = $7, data_realizacao = $8, horas_celula_na_inspecao = $9, horas_motor_na_inspecao = $10, oficina_executante = $11, historico = $12, porte_obrigatorio = $13, porte_obrigatorio_anexos = $14 WHERE id = $15`,
      [
        aeronaveId,
        nome,
        sistema || 'celula',
        conteudo || '',
        observacao || null,
        limiteHoras || 0,
        limiteDias || 0,
        dataRealizacao || '',
        horasCelulaNaInspecao || 0,
        sistema === 'motor' ? (horasMotorNaInspecao || 0) : 0,
        oficinaExecutante || null,
        historicoJson,
        isPorteObrigatorio,
        porteAnexosJson,
        id
      ]
    );
    return { ...insp, historico: historicoList, porteObrigatorio: isPorteObrigatorio, porteObrigatorioAnexos: porteAnexosList };
  } catch (err: any) {
    setDbConnectionError('Erro ao atualizar inspeção periódica: ' + err.message);
    throw err;
  }
}

export async function deleteInspecaoPeriodica(id: string): Promise<void> {
  try {
    const p = checkPool();
    await p.query('DELETE FROM inspecoes_periodicas WHERE id = $1', [id]);
  } catch (err: any) {
    setDbConnectionError('Erro ao deletar inspeção periódica: ' + err.message);
    throw err;
  }
}

// CADERNETAS (CÉLULA, MOTOR E HÉLICE)
function normalizeCadernetaTipo(tipo?: string): 'celula' | 'motor' | 'helice' {
  if (tipo === 'motor' || tipo === 'helice') return tipo;
  return 'celula';
}

export async function getCadernetas(aeronaveId?: string): Promise<Caderneta[]> {
  try {
    const p = checkPool();
    let query = 'SELECT id, aeronave_id, tipo, nome, fabricante, modelo, numero_serie, anexos_meta, created_at FROM cadernetas';
    const params: any[] = [];
    if (aeronaveId) {
      query += ' WHERE aeronave_id = $1';
      params.push(aeronaveId);
    }
    query += ' ORDER BY created_at DESC, nome ASC';
    const res = await queryWithRetry(() => p.query(query, params));
    const results: Caderneta[] = [];
    for (const row of res.rows) {
      let meta = parseAnexosMeta(row.anexos_meta);
      if (meta === null) {
        meta = await ensureRowAnexosMeta(p, 'cadernetas', row.id);
      }
      results.push({
        id: row.id,
        aeronaveId: row.aeronave_id,
        tipo: normalizeCadernetaTipo(row.tipo),
        nome: row.nome,
        fabricante: row.fabricante || '',
        modelo: row.modelo || '',
        numeroSerie: row.numero_serie || '',
        anexos: buildLightAnexos('cadernetas', row.id, meta),
        created_at: row.created_at
      });
    }
    return results;
  } catch (err: any) {
    setDbConnectionError('Erro na consulta de cadernetas: ' + err.message);
    throw err;
  }
}

export async function addCaderneta(cad: Caderneta): Promise<Caderneta> {
  try {
    const p = checkPool();
    const tipoNorm = normalizeCadernetaTipo(cad.tipo);
    const anexosList = Array.isArray(cad.anexos)
      ? cad.anexos.filter(a => a && a.nome && a.dados && a.dados.startsWith('data:'))
      : [];
    const anexosJson = anexosList.length > 0 ? JSON.stringify(anexosList) : null;
    const anexosMeta = buildAnexosMeta(anexosList);
    const anexosMetaJson = JSON.stringify(anexosMeta);

    await p.query(
      `INSERT INTO cadernetas (id, aeronave_id, tipo, nome, fabricante, modelo, numero_serie, anexos, anexos_meta)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        cad.id,
        cad.aeronaveId,
        tipoNorm,
        cad.nome,
        cad.fabricante || '',
        cad.modelo || '',
        cad.numeroSerie || '',
        anexosJson,
        anexosMetaJson
      ]
    );

    return {
      ...cad,
      tipo: tipoNorm,
      fabricante: cad.fabricante || '',
      modelo: cad.modelo || '',
      numeroSerie: cad.numeroSerie || '',
      anexos: buildLightAnexos('cadernetas', cad.id, anexosMeta)
    };
  } catch (err: any) {
    setDbConnectionError('Erro ao adicionar caderneta: ' + err.message);
    throw err;
  }
}

export async function updateCaderneta(cad: Caderneta): Promise<Caderneta> {
  try {
    const p = checkPool();
    const tipoNorm = normalizeCadernetaTipo(cad.tipo);
    const anexosList = await resolveAnexosForSave(p, 'cadernetas', cad.id, cad.anexos);
    const anexosJson = anexosList.length > 0 ? JSON.stringify(anexosList) : null;
    const anexosMeta = buildAnexosMeta(anexosList);
    const anexosMetaJson = JSON.stringify(anexosMeta);

    await p.query(
      `UPDATE cadernetas SET aeronave_id = $1, tipo = $2, nome = $3, fabricante = $4, modelo = $5, numero_serie = $6, anexos = $7, anexos_meta = $8 WHERE id = $9`,
      [
        cad.aeronaveId,
        tipoNorm,
        cad.nome,
        cad.fabricante || '',
        cad.modelo || '',
        cad.numeroSerie || '',
        anexosJson,
        anexosMetaJson,
        cad.id
      ]
    );

    return {
      ...cad,
      tipo: tipoNorm,
      fabricante: cad.fabricante || '',
      modelo: cad.modelo || '',
      numeroSerie: cad.numeroSerie || '',
      anexos: buildLightAnexos('cadernetas', cad.id, anexosMeta)
    };
  } catch (err: any) {
    setDbConnectionError('Erro ao atualizar caderneta: ' + err.message);
    throw err;
  }
}

export async function deleteCaderneta(id: string): Promise<void> {
  try {
    const p = checkPool();
    await p.query('DELETE FROM cadernetas WHERE id = $1', [id]);
  } catch (err: any) {
    setDbConnectionError('Erro ao deletar caderneta: ' + err.message);
    throw err;
  }
}
