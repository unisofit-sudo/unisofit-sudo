import express from 'express';
import fs from 'fs';
import path from 'path';
import { createServer as createViteServer } from 'vite';
import {
  initDb,
  getClientes,
  addCliente,
  updateCliente,
  deleteCliente,
  getAeronaves,
  getAeronaveById,
  addAeronave,
  updateAeronave,
  deleteAeronave,
  getHistoricoVoos,
  addVoo,
  signVooPilot,
  signVooOperator,
  signVoosOperatorBatch,
  rectifyVoo,
  resolveDiscrepanciaVoo,
  deleteVoo,
  getComponentes,
  addComponente,
  updateComponente,
  deleteComponente,
  getRevisoes,
  addRevisao,
  updateRevisaoOficina,
  appendAnexosRevisao,
  deleteRevisao,
  getDbConnectionStatus,
  reconfigureAndInitDb,
  getUsuariosOficina,
  getUsuarioOficinaByEmail,
  addUsuarioOficina,
  updateUsuarioOficina,
  deleteUsuarioOficina,
  getUsuariosPilotos,
  getUsuarioPilotoByEmail,
  getUsuarioPilotoByCanac,
  addUsuarioPiloto,
  updateUsuarioPiloto,
  deleteUsuarioPiloto,
  getInspecoesPeriodicas,
  addInspecaoPeriodica,
  updateInspecaoPeriodica,
  deleteInspecaoPeriodica,
  getCadernetas,
  addCaderneta,
  updateCaderneta,
  deleteCaderneta,
  getAnexoArquivo
} from './src/server/db.js';

async function startServer() {
  const app = express();
  const PORT = 3000;

  // Habilitar JSON de alta capacidade para suportar múltiplos anexos de até 50MB em Base64
  app.use(express.json({ limit: '250mb' }));
  app.use(express.urlencoded({ limit: '250mb', extended: true }));

  // Inicializar Banco de dados
  await initDb();

  // --- API ROUTES ---

  // Health check
  app.get('/api/health', (req, res) => {
    const dbStatus = getDbConnectionStatus();
    res.json({
      status: 'ok',
      time: new Date().toISOString(),
      database: dbStatus
    });
  });

  // Web App Manifest dedicado para o App Mobile do Piloto
  app.get('/piloto-manifest.webmanifest', (req, res) => {
    res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.json({
      id: '/piloto',
      name: 'LOGGY Piloto - Diário e Documentos',
      short_name: 'LOGGY Piloto',
      description: 'Aplicativo do piloto para Diário de Bordo e Documentos de Porte Obrigatório offline.',
      theme_color: '#0f172a',
      background_color: '#020617',
      display: 'standalone',
      orientation: 'portrait-primary',
      start_url: '/piloto',
      scope: '/',
      lang: 'pt-BR',
      icons: [
        {
          src: '/pwa-192x192.png',
          sizes: '192x192',
          type: 'image/png',
          purpose: 'any',
        },
        {
          src: '/pwa-512x512.png',
          sizes: '512x512',
          type: 'image/png',
          purpose: 'any',
        },
        {
          src: '/pwa-maskable-512x512.png',
          sizes: '512x512',
          type: 'image/png',
          purpose: 'maskable',
        },
      ],
    });
  });

  // Reconfigurar conexão do banco em tempo de execução
  app.post('/api/config-database', async (req, res) => {
    const { databaseUrl } = req.body;
    if (!databaseUrl) {
      return res.status(400).json({ success: false, error: 'A URL de conexão (databaseUrl) é obrigatória.' });
    }
    
    try {
      await reconfigureAndInitDb(databaseUrl);
      res.json({ success: true, message: 'Banco de dados configurado e tabelas inicializadas com sucesso!' });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message || 'Erro ao reconfigurar banco de dados.' });
    }
  });

  // Login da aplicação
  app.post('/api/login', async (req, res) => {
    const { email, password, onlyPilot } = req.body;
    if (!email || !password) {
      return res.status(400).json({ success: false, error: 'Login (E-mail ou Código ANAC) e senha são obrigatórios.' });
    }

    const rawIdentifier = String(email).trim();
    const cleanEmail = rawIdentifier.toLowerCase();
    const restrictToPilot = Boolean(onlyPilot);

    // 1. Verifica se é administrador
    if (cleanEmail === 'lucas.trombeta@unisofit.com.br' && password === 'Unis0fit2011@') {
      if (restrictToPilot) {
        return res.status(403).json({
          success: false,
          error: 'Acesso restrito a Pilotos neste aplicativo. Utilize seu Código ANAC (6 dígitos) ou e-mail de piloto.',
        });
      }
      return res.json({
        success: true,
        role: 'admin',
        user: {
          id: 'admin',
          nome: 'Lucas Trombeta (Admin)',
          email: 'lucas.trombeta@unisofit.com.br',
          documento: 'Administrador'
        }
      });
    }

    // 2. Busca na base de clientes e pilotos
    try {
      const clientes = await getClientes();

      // Se modo exclusivo Piloto, verifica piloto primeiro (caso e-mail coincida)
      const normalizedCanac = rawIdentifier.replace(/\s+/g, '');
      const isCanacFormat = /^\d{6}$/.test(normalizedCanac);
      const pilotoUser = isCanacFormat
        ? await getUsuarioPilotoByCanac(normalizedCanac)
        : (cleanEmail.includes('@') ? await getUsuarioPilotoByEmail(cleanEmail) : null);

      if (restrictToPilot && pilotoUser && pilotoUser.senha === password) {
        if (pilotoUser.tipoPrazo === 'determinado' && pilotoUser.prazoAcesso) {
          const today = new Date().toISOString().split('T')[0];
          if (pilotoUser.prazoAcesso < today) {
            return res.status(403).json({
              success: false,
              error: `Acesso expirado! O período concedido para este piloto terminou em ${pilotoUser.prazoAcesso.split('-').reverse().join('/')}.`
            });
          }
        }

        const ownerClient = clientes.find(c => c.id === pilotoUser.clienteId);
        if (!ownerClient) {
          return res.status(404).json({ success: false, error: 'Cliente proprietário associado a este piloto não encontrado.' });
        }

        return res.json({
          success: true,
          role: 'piloto',
          user: ownerClient,
          pilotoUser: {
            id: pilotoUser.id,
            nome: pilotoUser.nome,
            email: pilotoUser.email || '',
            canac: pilotoUser.canac || '',
            tipoPrazo: pilotoUser.tipoPrazo,
            prazoAcesso: pilotoUser.prazoAcesso || '',
          }
        });
      }

      const matchedClient = clientes.find(
        c => c.email.trim().toLowerCase() === cleanEmail && (c.senha || '') === password
      );

      if (matchedClient) {
        if (restrictToPilot) {
          return res.status(403).json({
            success: false,
            error: 'Acesso restrito a Pilotos neste aplicativo. Utilize seu Código ANAC (6 dígitos) ou e-mail de piloto.',
          });
        }
        return res.json({
          success: true,
          role: 'cliente',
          user: matchedClient
        });
      }

      // 3. Busca na base de usuários de oficina (acesso à documentação)
      const oficinaUser = await getUsuarioOficinaByEmail(cleanEmail);
      if (oficinaUser && oficinaUser.senha === password) {
        if (restrictToPilot) {
          return res.status(403).json({
            success: false,
            error: 'Acesso restrito a Pilotos neste aplicativo. Utilize seu Código ANAC (6 dígitos) ou e-mail de piloto.',
          });
        }
        // Verificar prazo de acesso
        if (oficinaUser.tipoPrazo === 'determinado' && oficinaUser.prazoAcesso) {
          const today = new Date().toISOString().split('T')[0]; // YYYY-MM-DD
          if (oficinaUser.prazoAcesso < today) {
            return res.status(403).json({ success: false, error: `Acesso expirado! O período concedido para este usuário terminou em ${oficinaUser.prazoAcesso.split('-').reverse().join('/')}.` });
          }
        }

        // Buscar dados do cliente proprietário para que o frontend carregue suas aeronaves normalmente
        const ownerClient = clientes.find(c => c.id === oficinaUser.clienteId);
        if (!ownerClient) {
          return res.status(404).json({ success: false, error: 'Cliente proprietário associado a este acesso não encontrado.' });
        }

        return res.json({
          success: true,
          role: 'oficina',
          user: ownerClient,
          oficinaUser: {
            id: oficinaUser.id,
            nome: oficinaUser.nome,
            email: oficinaUser.email
          }
        });
      }

      // 4. Busca na base de pilotos pelo código ANAC (acesso exclusivo ao Diário de Bordo)
      if (pilotoUser && pilotoUser.senha === password) {
        if (pilotoUser.tipoPrazo === 'determinado' && pilotoUser.prazoAcesso) {
          const today = new Date().toISOString().split('T')[0];
          if (pilotoUser.prazoAcesso < today) {
            return res.status(403).json({
              success: false,
              error: `Acesso expirado! O período concedido para este piloto terminou em ${pilotoUser.prazoAcesso.split('-').reverse().join('/')}.`
            });
          }
        }

        const ownerClient = clientes.find(c => c.id === pilotoUser.clienteId);
        if (!ownerClient) {
          return res.status(404).json({ success: false, error: 'Cliente proprietário associado a este piloto não encontrado.' });
        }

        return res.json({
          success: true,
          role: 'piloto',
          user: ownerClient,
          pilotoUser: {
            id: pilotoUser.id,
            nome: pilotoUser.nome,
            email: pilotoUser.email || '',
            canac: pilotoUser.canac || '',
            tipoPrazo: pilotoUser.tipoPrazo,
            prazoAcesso: pilotoUser.prazoAcesso || '',
          }
        });
      }

      res.status(401).json({ success: false, error: 'Credenciais ou senha inválidos.' });
    } catch (err: any) {
      res.status(500).json({ success: false, error: 'Erro ao autenticar usuário no banco de dados. Verifique a conexão com o banco.' });
    }
  });

  // --- CLIENTES ---
  app.get('/api/clientes', async (req, res) => {
    try {
      const list = await getClientes();
      res.json(list);
    } catch (error: any) {
      res.status(500).json({ error: error.message });
    }
  });

  app.post('/api/clientes', async (req, res) => {
    try {
      const cliente = req.body;
      if (!cliente.id) cliente.id = 'cli_' + Math.random().toString(36).substr(2, 9);
      const created = await addCliente(cliente);
      res.status(201).json(created);
    } catch (error: any) {
      res.status(500).json({ error: error.message });
    }
  });

  app.put('/api/clientes', async (req, res) => {
    try {
      const cliente = req.body;
      const updated = await updateCliente(cliente);
      res.json(updated);
    } catch (error: any) {
      res.status(500).json({ error: error.message });
    }
  });

  app.delete('/api/clientes/:id', async (req, res) => {
    try {
      await deleteCliente(req.params.id);
      res.json({ success: true });
    } catch (error: any) {
      res.status(500).json({ error: error.message });
    }
  });

  // --- USUÁRIOS DE OFICINA ---
  app.get('/api/usuarios-oficina', async (req, res) => {
    try {
      const { clienteId } = req.query;
      if (!clienteId) {
        return res.status(400).json({ error: 'O ID do cliente (clienteId) é obrigatório.' });
      }
      const list = await getUsuariosOficina(String(clienteId));
      res.json(list);
    } catch (error: any) {
      res.status(500).json({ error: error.message });
    }
  });

  app.post('/api/usuarios-oficina', async (req, res) => {
    try {
      const user = req.body;
      if (!user.id) user.id = 'ofi_' + Math.random().toString(36).substr(2, 9);
      if (!user.clienteId) {
        return res.status(400).json({ error: 'O ID do cliente (clienteId) é obrigatório.' });
      }
      const created = await addUsuarioOficina(user);
      res.status(201).json(created);
    } catch (error: any) {
      res.status(500).json({ error: error.message });
    }
  });

  app.put('/api/usuarios-oficina', async (req, res) => {
    try {
      const user = req.body;
      if (!user.id) {
        return res.status(400).json({ error: 'O ID do usuário é obrigatório.' });
      }
      const updated = await updateUsuarioOficina(user);
      res.json(updated);
    } catch (error: any) {
      res.status(500).json({ error: error.message });
    }
  });

  app.delete('/api/usuarios-oficina/:id', async (req, res) => {
    try {
      await deleteUsuarioOficina(req.params.id);
      res.json({ success: true });
    } catch (error: any) {
      res.status(500).json({ error: error.message });
    }
  });

  // --- USUÁRIOS PILOTOS (DIÁRIO DE BORDO) ---
  app.get('/api/usuarios-pilotos', async (req, res) => {
    try {
      const { clienteId } = req.query;
      if (!clienteId) {
        return res.status(400).json({ error: 'O ID do cliente (clienteId) é obrigatório.' });
      }
      const list = await getUsuariosPilotos(String(clienteId));
      res.json(list);
    } catch (error: any) {
      res.status(500).json({ error: error.message });
    }
  });

  app.post('/api/usuarios-pilotos', async (req, res) => {
    try {
      const user = req.body;
      if (!user.id) user.id = 'plt_' + Math.random().toString(36).substr(2, 9);
      if (!user.clienteId) {
        return res.status(400).json({ error: 'O ID do cliente (clienteId) é obrigatório.' });
      }
      user.canac = user.canac ? String(user.canac).replace(/\D/g, '').slice(0, 6) : '';
      if (user.canac.length !== 6) {
        return res.status(400).json({ error: 'O código ANAC (6 números) é obrigatório para o login do piloto.' });
      }
      const existing = await getUsuarioPilotoByCanac(user.canac);
      if (existing) {
        return res.status(400).json({ error: 'Já existe um piloto cadastrado com este código ANAC.' });
      }
      user.email = user.email ? String(user.email).trim() : '';
      const created = await addUsuarioPiloto(user);
      res.status(201).json(created);
    } catch (error: any) {
      res.status(500).json({ error: error.message });
    }
  });

  app.put('/api/usuarios-pilotos', async (req, res) => {
    try {
      const user = req.body;
      if (!user.id) {
        return res.status(400).json({ error: 'O ID do piloto é obrigatório.' });
      }
      user.canac = user.canac ? String(user.canac).replace(/\D/g, '').slice(0, 6) : '';
      if (user.canac.length !== 6) {
        return res.status(400).json({ error: 'O código ANAC (6 números) é obrigatório para o login do piloto.' });
      }
      const existing = await getUsuarioPilotoByCanac(user.canac);
      if (existing && existing.id !== user.id) {
        return res.status(400).json({ error: 'Já existe outro piloto cadastrado com este código ANAC.' });
      }
      user.email = user.email ? String(user.email).trim() : '';
      const updated = await updateUsuarioPiloto(user);
      res.json(updated);
    } catch (error: any) {
      res.status(500).json({ error: error.message });
    }
  });

  app.delete('/api/usuarios-pilotos/:id', async (req, res) => {
    try {
      await deleteUsuarioPiloto(req.params.id);
      res.json({ success: true });
    } catch (error: any) {
      res.status(500).json({ error: error.message });
    }
  });

  // --- AERONAVES ---
  app.get('/api/aeronaves', async (req, res) => {
    try {
      const clienteId = req.query.clienteId as string;
      const list = await getAeronaves(clienteId);
      res.json(list);
    } catch (error: any) {
      res.status(500).json({ error: error.message });
    }
  });

  app.get('/api/aeronaves/:id', async (req, res) => {
    try {
      const aero = await getAeronaveById(req.params.id);
      if (!aero) return res.status(404).json({ error: 'Aeronave não encontrada' });
      res.json(aero);
    } catch (error: any) {
      res.status(500).json({ error: error.message });
    }
  });

  app.post('/api/aeronaves', async (req, res) => {
    try {
      const aero = req.body;
      if (!aero.id) aero.id = 'aer_' + Math.random().toString(36).substr(2, 9);
      if (typeof aero.horasTotais !== 'number') aero.horasTotais = Number(aero.horasTotais || 0);
      if (typeof aero.horasMotor !== 'number') aero.horasMotor = Number(aero.horasMotor || 0);
      if (typeof aero.horasHelice !== 'number') aero.horasHelice = Number(aero.horasHelice || 0);
      if (typeof aero.ano !== 'number') aero.ano = Number(aero.ano || new Date().getFullYear());
      const created = await addAeronave(aero);
      res.status(201).json(created);
    } catch (error: any) {
      res.status(500).json({ error: error.message });
    }
  });

  app.put('/api/aeronaves', async (req, res) => {
    try {
      const aero = req.body;
      if (typeof aero.horasTotais !== 'number') aero.horasTotais = Number(aero.horasTotais || 0);
      if (typeof aero.horasMotor !== 'number') aero.horasMotor = Number(aero.horasMotor || 0);
      if (typeof aero.horasHelice !== 'number') aero.horasHelice = Number(aero.horasHelice || 0);
      if (typeof aero.ano !== 'number') aero.ano = Number(aero.ano || new Date().getFullYear());
      const updated = await updateAeronave(aero);
      res.json(updated);
    } catch (error: any) {
      res.status(500).json({ error: error.message });
    }
  });

  app.delete('/api/aeronaves/:id', async (req, res) => {
    try {
      await deleteAeronave(req.params.id);
      res.json({ success: true });
    } catch (error: any) {
      res.status(500).json({ error: error.message });
    }
  });

  // --- HISTÓRICO DE VOOS (DIÁRIO DE BORDO RBAC 91) ---
  app.get('/api/historico', async (req, res) => {
    try {
      const aeronaveId = req.query.aeronaveId as string;
      const list = await getHistoricoVoos(aeronaveId);
      res.json(list);
    } catch (error: any) {
      res.status(500).json({ error: error.message });
    }
  });

  app.post('/api/historico', async (req, res) => {
    try {
      const voo = { ...(req.body || {}) };
      if (!voo.id) voo.id = 'voo_' + Math.random().toString(36).substr(2, 9);
      voo.de = voo.de ? String(voo.de).trim().toUpperCase().slice(0, 4) : undefined;
      voo.para = voo.para ? String(voo.para).trim().toUpperCase().slice(0, 4) : undefined;
      voo.partida = voo.partida ? String(voo.partida).trim().slice(0, 5) : undefined;
      voo.decolagem = voo.decolagem ? String(voo.decolagem).trim().slice(0, 5) : undefined;
      voo.pouso = voo.pouso ? String(voo.pouso).trim().slice(0, 5) : undefined;
      voo.corte = voo.corte ? String(voo.corte).trim().slice(0, 5) : undefined;
      voo.pax = voo.pax !== undefined && voo.pax !== '' ? parseInt(String(voo.pax).replace(/\D/g, ''), 10) || 0 : 0;
      voo.pc = voo.pc !== undefined && voo.pc !== '' ? parseInt(String(voo.pc).replace(/\D/g, ''), 10) || 0 : 0;
      voo.canac = voo.canac ? String(voo.canac).replace(/\D/g, '').slice(0, 6) : undefined;
      voo.funcaoPiloto = voo.funcaoPiloto ? String(voo.funcaoPiloto).trim().slice(0, 10) : 'P1';
      voo.horasVoo = Number(voo.horasVoo || 0);
      voo.horasDiurno =
        voo.horasDiurno !== undefined && voo.horasDiurno !== ''
          ? Math.max(0, Number(voo.horasDiurno))
          : undefined;
      voo.horasNoturno =
        voo.horasNoturno !== undefined && voo.horasNoturno !== ''
          ? Math.max(0, Number(voo.horasNoturno))
          : 0;
      voo.horasIfr =
        voo.horasIfr !== undefined && voo.horasIfr !== '' ? Math.max(0, Number(voo.horasIfr)) : 0;
      voo.combustivelTotal = voo.combustivelTotal
        ? String(voo.combustivelTotal).trim().slice(0, 100)
        : undefined;
      voo.cargaTotal = voo.cargaTotal ? String(voo.cargaTotal).trim().slice(0, 100) : undefined;
      voo.naturezaVoo = voo.naturezaVoo ? String(voo.naturezaVoo).trim() : 'privado';
      voo.segundoTripulanteNome = voo.segundoTripulanteNome
        ? String(voo.segundoTripulanteNome).trim().slice(0, 255)
        : undefined;
      voo.segundoTripulanteCanac = voo.segundoTripulanteCanac
        ? String(voo.segundoTripulanteCanac).replace(/\D/g, '').slice(0, 6) || undefined
        : undefined;
      voo.segundoTripulanteFuncao = voo.segundoTripulanteFuncao
        ? String(voo.segundoTripulanteFuncao).trim().slice(0, 10)
        : undefined;
      voo.discrepanciaStatus =
        voo.discrepanciaStatus === 'com_discrepancias' ? 'com_discrepancias' : 'sem_discrepancias';
      voo.discrepanciaTexto = voo.discrepanciaTexto ? String(voo.discrepanciaTexto).trim() : undefined;
      voo.discrepanciaDetectadaPor = voo.discrepanciaDetectadaPor
        ? String(voo.discrepanciaDetectadaPor).trim()
        : undefined;
      const created = await addVoo(voo);
      res.status(201).json(created);
    } catch (error: any) {
      res.status(error?.statusCode || 500).json({ error: error.message });
    }
  });

  app.post('/api/historico/:id/assinar-piloto', async (req, res) => {
    try {
      const { nome, canac } = req.body || {};
      const updated = await signVooPilot(req.params.id, {
        nome: String(nome || '').trim(),
        canac: canac ? String(canac).replace(/\D/g, '').slice(0, 6) : undefined,
      });
      res.json(updated);
    } catch (error: any) {
      res.status(error?.statusCode || 500).json({ error: error.message });
    }
  });

  app.post('/api/historico/:id/assinar-operador', async (req, res) => {
    try {
      const { nome, perfil, documento } = req.body || {};
      const validPerfil = perfil === 'admin' ? 'admin' : 'cliente';
      const updated = await signVooOperator(req.params.id, {
        nome: String(nome || 'Operador').trim(),
        perfil: validPerfil,
        documento: documento ? String(documento).trim() : undefined,
      });
      res.json(updated);
    } catch (error: any) {
      res.status(error?.statusCode || 500).json({ error: error.message });
    }
  });

  app.post('/api/historico/assinar-operador-lote', async (req, res) => {
    try {
      const { aeronaveId, nome, perfil, documento } = req.body || {};
      if (!aeronaveId) {
        return res.status(400).json({ error: 'aeronaveId é obrigatório.' });
      }
      const validPerfil = perfil === 'admin' ? 'admin' : 'cliente';
      const signedCount = await signVoosOperatorBatch(String(aeronaveId), {
        nome: String(nome || 'Operador').trim(),
        perfil: validPerfil,
        documento: documento ? String(documento).trim() : undefined,
      });
      res.json({ success: true, signedCount });
    } catch (error: any) {
      res.status(error?.statusCode || 500).json({ error: error.message });
    }
  });

  app.put('/api/historico/:id/retificar', async (req, res) => {
    try {
      const body = req.body || {};
      const actor = body.actor || {};
      const validPerfil =
        actor.perfil === 'piloto' ||
        actor.perfil === 'oficina' ||
        actor.perfil === 'admin' ||
        actor.perfil === 'cliente'
          ? actor.perfil
          : 'cliente';

      const updates: any = { ...body };
      delete updates.actor;
      if (updates.de !== undefined)
        updates.de = updates.de ? String(updates.de).trim().toUpperCase().slice(0, 4) : undefined;
      if (updates.para !== undefined)
        updates.para = updates.para ? String(updates.para).trim().toUpperCase().slice(0, 4) : undefined;
      if (updates.partida !== undefined)
        updates.partida = updates.partida ? String(updates.partida).trim().slice(0, 5) : undefined;
      if (updates.decolagem !== undefined)
        updates.decolagem = updates.decolagem ? String(updates.decolagem).trim().slice(0, 5) : undefined;
      if (updates.pouso !== undefined)
        updates.pouso = updates.pouso ? String(updates.pouso).trim().slice(0, 5) : undefined;
      if (updates.corte !== undefined)
        updates.corte = updates.corte ? String(updates.corte).trim().slice(0, 5) : undefined;
      if (updates.canac !== undefined)
        updates.canac = updates.canac ? String(updates.canac).replace(/\D/g, '').slice(0, 6) : undefined;
      if (updates.segundoTripulanteCanac !== undefined)
        updates.segundoTripulanteCanac = updates.segundoTripulanteCanac
          ? String(updates.segundoTripulanteCanac).replace(/\D/g, '').slice(0, 6)
          : undefined;

      const updated = await rectifyVoo(req.params.id, updates, {
        nome: String(actor.nome || 'Usuário').trim(),
        perfil: validPerfil,
        documento: actor.documento ? String(actor.documento).trim() : undefined,
      });
      res.json(updated);
    } catch (error: any) {
      res.status(error?.statusCode || 500).json({ error: error.message });
    }
  });

  app.post('/api/historico/:id/acao-corretiva', async (req, res) => {
    try {
      const { texto, executante, data, actor } = req.body || {};
      if (!String(texto || '').trim() || !String(executante || '').trim()) {
        return res
          .status(400)
          .json({ error: 'Informe a ação corretiva e a oficina/mecânico executante.' });
      }
      const validPerfil =
        actor?.perfil === 'piloto' ||
        actor?.perfil === 'oficina' ||
        actor?.perfil === 'admin' ||
        actor?.perfil === 'cliente'
          ? actor.perfil
          : 'oficina';
      const updated = await resolveDiscrepanciaVoo(
        req.params.id,
        {
          texto: String(texto).trim(),
          executante: String(executante).trim(),
          data: String(data || new Date().toISOString().split('T')[0]).trim(),
        },
        {
          nome: String(actor?.nome || executante).trim(),
          perfil: validPerfil,
          documento: actor?.documento ? String(actor.documento).trim() : undefined,
        }
      );
      res.json(updated);
    } catch (error: any) {
      res.status(error?.statusCode || 500).json({ error: error.message });
    }
  });

  app.delete('/api/historico/:id', async (req, res) => {
    try {
      await deleteVoo(req.params.id);
      res.json({ success: true });
    } catch (error: any) {
      res.status(error?.statusCode || 500).json({ error: error.message });
    }
  });

  // --- COMPONENTES CONTROLADOS ---
  app.get('/api/componentes', async (req, res) => {
    try {
      const aeronaveId = req.query.aeronaveId as string;
      const list = await getComponentes(aeronaveId);
      res.json(list);
    } catch (error: any) {
      res.status(500).json({ error: error.message });
    }
  });

  app.post('/api/componentes', async (req, res) => {
    try {
      const comp = req.body;
      if (!comp.id) comp.id = 'cmp_' + Math.random().toString(36).substr(2, 9);
      comp.limiteHoras = Number(comp.limiteHoras || 0);
      comp.limiteDias = Number(comp.limiteDias || 0);
      comp.horasInstalacao = Number(comp.horasInstalacao || 0);
      comp.horasInstalacaoMotor = comp.horasInstalacaoMotor !== undefined ? Number(comp.horasInstalacaoMotor || 0) : undefined;
      comp.horasInstalacaoHelice = comp.horasInstalacaoHelice !== undefined ? Number(comp.horasInstalacaoHelice || 0) : undefined;
      comp.ultimaRevisaoHoras = Number(comp.ultimaRevisaoHoras || 0);
      comp.porteObrigatorio = Boolean(comp.porteObrigatorio);
      comp.porteObrigatorioAnexos = Array.isArray(comp.porteObrigatorioAnexos)
        ? Array.from(new Set(comp.porteObrigatorioAnexos.map((x: any) => String(x || '').trim()).filter(Boolean)))
        : null;
      const created = await addComponente(comp);
      res.status(201).json(created);
    } catch (error: any) {
      res.status(500).json({ error: error.message });
    }
  });

  app.put('/api/componentes', async (req, res) => {
    try {
      const comp = req.body;
      comp.limiteHoras = Number(comp.limiteHoras || 0);
      comp.limiteDias = Number(comp.limiteDias || 0);
      comp.horasInstalacao = Number(comp.horasInstalacao || 0);
      comp.horasInstalacaoMotor = comp.horasInstalacaoMotor !== undefined ? Number(comp.horasInstalacaoMotor || 0) : undefined;
      comp.horasInstalacaoHelice = comp.horasInstalacaoHelice !== undefined ? Number(comp.horasInstalacaoHelice || 0) : undefined;
      comp.ultimaRevisaoHoras = Number(comp.ultimaRevisaoHoras || 0);
      comp.porteObrigatorio = Boolean(comp.porteObrigatorio);
      comp.porteObrigatorioAnexos = Array.isArray(comp.porteObrigatorioAnexos)
        ? Array.from(new Set(comp.porteObrigatorioAnexos.map((x: any) => String(x || '').trim()).filter(Boolean)))
        : null;
      const updated = await updateComponente(comp);
      res.json(updated);
    } catch (error: any) {
      res.status(500).json({ error: error.message });
    }
  });

  app.delete('/api/componentes/:id', async (req, res) => {
    try {
      await deleteComponente(req.params.id);
      res.json({ success: true });
    } catch (error: any) {
      res.status(500).json({ error: error.message });
    }
  });

  // --- INSPEÇÕES PERIÓDICAS ---
  app.get('/api/inspecoes-periodicas', async (req, res) => {
    try {
      const aeronaveId = req.query.aeronaveId as string;
      const list = await getInspecoesPeriodicas(aeronaveId);
      res.json(list);
    } catch (error: any) {
      res.status(500).json({ error: error.message });
    }
  });

  app.post('/api/inspecoes-periodicas', async (req, res) => {
    try {
      const insp = req.body;
      if (!insp.id) insp.id = 'ins_' + Math.random().toString(36).substr(2, 9);
      insp.limiteHoras = Number(insp.limiteHoras || 0);
      insp.limiteDias = Number(insp.limiteDias || 0);
      insp.horasCelulaNaInspecao = Number(insp.horasCelulaNaInspecao || 0);
      insp.horasMotorNaInspecao = insp.sistema === 'motor' ? Number(insp.horasMotorNaInspecao || 0) : 0;
      insp.porteObrigatorio = Boolean(insp.porteObrigatorio);
      insp.porteObrigatorioAnexos = Array.isArray(insp.porteObrigatorioAnexos)
        ? Array.from(new Set(insp.porteObrigatorioAnexos.map((x: any) => String(x || '').trim()).filter(Boolean)))
        : null;
      const created = await addInspecaoPeriodica(insp);
      res.status(201).json(created);
    } catch (error: any) {
      res.status(500).json({ error: error.message });
    }
  });

  app.put('/api/inspecoes-periodicas', async (req, res) => {
    try {
      const insp = req.body;
      insp.limiteHoras = Number(insp.limiteHoras || 0);
      insp.limiteDias = Number(insp.limiteDias || 0);
      insp.horasCelulaNaInspecao = Number(insp.horasCelulaNaInspecao || 0);
      insp.horasMotorNaInspecao = insp.sistema === 'motor' ? Number(insp.horasMotorNaInspecao || 0) : 0;
      insp.porteObrigatorio = Boolean(insp.porteObrigatorio);
      insp.porteObrigatorioAnexos = Array.isArray(insp.porteObrigatorioAnexos)
        ? Array.from(new Set(insp.porteObrigatorioAnexos.map((x: any) => String(x || '').trim()).filter(Boolean)))
        : null;
      const updated = await updateInspecaoPeriodica(insp);
      res.json(updated);
    } catch (error: any) {
      res.status(500).json({ error: error.message });
    }
  });

  app.delete('/api/inspecoes-periodicas/:id', async (req, res) => {
    try {
      await deleteInspecaoPeriodica(req.params.id);
      res.json({ success: true });
    } catch (error: any) {
      res.status(500).json({ error: error.message });
    }
  });

  // --- LAUDOS E INSREÇÕES ---
  app.get('/api/revisoes', async (req, res) => {
    try {
      const aeronaveId = req.query.aeronaveId as string;
      const list = await getRevisoes(aeronaveId);
      res.json(list);
    } catch (error: any) {
      res.status(500).json({ error: error.message });
    }
  });

  app.post('/api/revisoes', async (req, res) => {
    try {
      const rev = req.body;
      if (!rev.id) rev.id = 'rev_' + Math.random().toString(36).substr(2, 9);
      rev.horasNaRevisao = Number(rev.horasNaRevisao || 0);
      if (rev.horasMotorNaRevisao !== undefined) {
        rev.horasMotorNaRevisao = Number(rev.horasMotorNaRevisao || 0);
      }
      if (rev.horasHeliceNaRevisao !== undefined) {
        rev.horasHeliceNaRevisao = Number(rev.horasHeliceNaRevisao || 0);
      }
      rev.componentesIds = Array.isArray(rev.componentesIds) ? rev.componentesIds : [];
      rev.inspecoesIds = Array.isArray(rev.inspecoesIds) ? rev.inspecoesIds : [];
      rev.oficinaExecutante = rev.oficinaExecutante ? String(rev.oficinaExecutante).trim() : undefined;
      rev.anexos = Array.isArray(rev.anexos) ? rev.anexos : [];
      const created = await addRevisao(rev);
      res.status(201).json(created);
    } catch (error: any) {
      res.status(500).json({ error: error.message });
    }
  });

  app.put('/api/revisoes/:id/oficina', async (req, res) => {
    try {
      const oficinaExecutante = req.body?.oficinaExecutante ? String(req.body.oficinaExecutante).trim() : '';
      if (!oficinaExecutante) {
        return res.status(400).json({ error: 'Informe o nome da oficina executante.' });
      }
      const updated = await updateRevisaoOficina(req.params.id, oficinaExecutante);
      res.json(updated);
    } catch (error: any) {
      res.status(500).json({ error: error.message || 'Erro ao atualizar oficina executante.' });
    }
  });

  app.post('/api/revisoes/:id/anexos', async (req, res) => {
    try {
      const novos = Array.isArray(req.body?.anexos) ? req.body.anexos : [];
      if (novos.length === 0) {
        return res.status(400).json({ error: 'Selecione ao menos um arquivo PDF para anexar.' });
      }
      const updated = await appendAnexosRevisao(req.params.id, novos);
      res.json(updated);
    } catch (error: any) {
      res.status(500).json({ error: error.message || 'Erro ao anexar PDF.' });
    }
  });

  app.delete('/api/revisoes/:id', async (req, res) => {
    try {
      await deleteRevisao(req.params.id);
      res.json({ success: true });
    } catch (error: any) {
      res.status(500).json({ error: error.message });
    }
  });

  // --- CADERNETAS (CÉLULA, MOTOR E HÉLICE) ---
  app.get('/api/cadernetas', async (req, res) => {
    try {
      const aeronaveId = req.query.aeronaveId as string;
      const list = await getCadernetas(aeronaveId);
      res.json(list);
    } catch (error: any) {
      res.status(500).json({ error: error.message });
    }
  });

  app.post('/api/cadernetas', async (req, res) => {
    try {
      const cad = req.body;
      if (!cad.aeronaveId || !String(cad.nome || '').trim()) {
        res.status(400).json({ error: 'Aeronave e Nome da caderneta são obrigatórios.' });
        return;
      }
      if (!cad.id) cad.id = 'cad_' + Math.random().toString(36).substr(2, 9);
      cad.nome = String(cad.nome).trim();
      cad.fabricante = String(cad.fabricante || '').trim();
      cad.modelo = String(cad.modelo || '').trim();
      cad.numeroSerie = String(cad.numeroSerie || '').trim();
      cad.tipo = cad.tipo === 'motor' || cad.tipo === 'helice' ? cad.tipo : 'celula';
      cad.anexos = Array.isArray(cad.anexos) ? cad.anexos : [];
      const created = await addCaderneta(cad);
      res.status(201).json(created);
    } catch (error: any) {
      res.status(500).json({ error: error.message });
    }
  });

  app.put('/api/cadernetas', async (req, res) => {
    try {
      const cad = req.body;
      if (!cad.id || !cad.aeronaveId || !String(cad.nome || '').trim()) {
        res.status(400).json({ error: 'ID, Aeronave e Nome da caderneta são obrigatórios.' });
        return;
      }
      cad.nome = String(cad.nome).trim();
      cad.fabricante = String(cad.fabricante || '').trim();
      cad.modelo = String(cad.modelo || '').trim();
      cad.numeroSerie = String(cad.numeroSerie || '').trim();
      cad.tipo = cad.tipo === 'motor' || cad.tipo === 'helice' ? cad.tipo : 'celula';
      cad.anexos = Array.isArray(cad.anexos) ? cad.anexos : [];
      const updated = await updateCaderneta(cad);
      res.json(updated);
    } catch (error: any) {
      res.status(500).json({ error: error.message });
    }
  });

  app.delete('/api/cadernetas/:id', async (req, res) => {
    try {
      await deleteCaderneta(req.params.id);
      res.json({ success: true });
    } catch (error: any) {
      res.status(500).json({ error: error.message });
    }
  });

  // --- DOWNLOAD / VISUALIZAÇÃO SOB DEMANDA DE ANEXOS (PDFs e Imagens) ---
  app.get('/api/arquivo/:tabela/:id/:index', async (req, res) => {
    try {
      const { tabela, id, index } = req.params;
      if (tabela !== 'componentes' && tabela !== 'revisoes' && tabela !== 'cadernetas') {
        return res.status(400).json({ error: 'Tabela de arquivo inválida.' });
      }
      const idx = parseInt(index, 10);
      if (Number.isNaN(idx) || idx < 0) {
        return res.status(400).json({ error: 'Índice de arquivo inválido.' });
      }
      const file = await getAnexoArquivo(tabela, id, idx);
      if (!file) {
        return res.status(404).json({ error: 'Arquivo não encontrado.' });
      }
      const isDownload = req.query.download === '1' || req.query.download === 'true';
      const safeAsciiName = file.nome.replace(/[^\w.\-() ]+/g, '_');
      const encodedName = encodeURIComponent(file.nome);
      res.setHeader('Content-Type', file.mimeType);
      res.setHeader('Content-Length', String(file.buffer.length));
      res.setHeader(
        'Content-Disposition',
        `${isDownload ? 'attachment' : 'inline'}; filename="${safeAsciiName}"; filename*=UTF-8''${encodedName}`
      );
      res.setHeader('Cache-Control', 'private, max-age=3600');
      res.send(file.buffer);
    } catch (error: any) {
      res.status(500).json({ error: error.message || 'Erro ao carregar arquivo.' });
    }
  });

  // Catch-all JSON 404 for unknown /api routes so SPA middleware never serves HTML for API requests
  app.use('/api', (req, res) => {
    res.status(404).json({ error: `Rota de API não encontrada: ${req.method} ${req.originalUrl}` });
  });

  // --- VITE MIDDLEWARE SETUP ---
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
      plugins:
        process.env.DISABLE_HMR === 'true'
          ? [
              {
                name: 'disable-hmr-client-ws',
                enforce: 'post',
                transform(code, id) {
                  if (id.includes('vite/dist/client/client.mjs')) {
                    return code
                      .replace(
                        'transport.connect(createHMRHandler(handleMessage));',
                        '/* HMR disabled via DISABLE_HMR */'
                      )
                      .replace(
                        'throw new Error("send was called before connect");',
                        'return;'
                      );
                  }
                },
              },
            ]
          : [],
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    const indexPath = path.join(distPath, 'index.html');
    app.use(express.static(distPath));
    app.get('*', (req, res) => {
      if (req.path.startsWith('/piloto') && fs.existsSync(indexPath)) {
        const html = fs
          .readFileSync(indexPath, 'utf-8')
          .replace(/href="\/manifest\.webmanifest"/g, 'href="/piloto-manifest.webmanifest"')
          .replace(/<title>.*?<\/title>/, '<title>LOGGY Piloto - Diário e Documentos</title>')
          .replace(
            /<meta name="apple-mobile-web-app-title" content="[^"]*"\s*\/?>/,
            '<meta name="apple-mobile-web-app-title" content="LOGGY Piloto" />'
          );
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.send(html);
        return;
      }
      res.sendFile(indexPath);
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server running on http://0.0.0.0:${PORT}`);
  });
}

startServer();
