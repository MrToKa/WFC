import { canGlobal } from '../authorization/policy.js';
import { catalogMessage, listCatalogChats, openCatalogChat, readCatalogChat, saveCatalogReply } from './materialChat.js';
import { Router } from 'express';
import { z } from 'zod';
import { authenticate, loadCurrentUserRole } from '../middleware.js';
import { PathFinderError } from '../pathfinder/errors.js';
import { requireAssistantKey } from './accountTransport.js';
import { pagePrompt, requestPageAssistant } from './pageRequest.js';
import { catalogEndpoints } from './catalogContext.js';
import { cadDesignEnabled } from '../cadDesign/configuration.js';

export const pageAssistantRouter = Router();
export const catalogQuestionRouter = Router();

// Mounted after the Materials authentication and catalog access middleware.
catalogQuestionRouter.use('/:catalog/assistant', (req, res, next) => {
  const { catalog } = req.params;
  if (!Object.hasOwn(catalogEndpoints, catalog) || (catalog === 'components' && !cadDesignEnabled())) {
    res.sendStatus(404);
    return;
  }
  next();
});

catalogQuestionRouter.get('/:catalog/assistant/chats', async (req, res, next) => {
  try {
    res.set('Cache-Control', 'no-store').json(await listCatalogChats(req.userId!, catalogEndpoints[req.params.catalog]));
  } catch (error) { next(error); }
});

catalogQuestionRouter.get('/:catalog/assistant/chats/:id', async (req, res, next) => {
  if (!z.string().uuid().safeParse(req.params.id).success) { res.sendStatus(404); return; }
  try {
    const turns = await readCatalogChat(req.userId!, catalogEndpoints[req.params.catalog], req.params.id);
    res.set('Cache-Control', 'no-store');
    if (!turns.length) res.sendStatus(404);
    else res.json(turns);
  } catch (error) { next(error); }
});
catalogQuestionRouter.post('/:catalog/assistant/question', requireAssistantKey, async (req, res, next) => {
  const endpoint = req.params.catalog;
  const parsed = catalogMessage.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: 'Invalid assistant request.' }); return; }
  try {
    const catalog = catalogEndpoints[endpoint];
    const chat = await openCatalogChat(req.userId!, catalog, parsed.data.prompt, parsed.data.chat);
    const { answer } = await requestPageAssistant(req.userId!, parsed.data.prompt, '/materials', catalog, true, chat?.history);
    res.set('Cache-Control', 'no-store').json(await saveCatalogReply(chat, { answer }));
  } catch (error) {
    if (!(error instanceof PathFinderError)) { next(error); return; }
    res.status(error.status).json({ error: error.message });
  }
});

pageAssistantRouter.post('/page', authenticate, loadCurrentUserRole, (req, res, next) => {
  if (canGlobal(req.role, 'assistant.page')) next();
  else res.sendStatus(403);
}, requireAssistantKey, async (req, res) => {
  const parsed = z.object({
    prompt: pagePrompt,
    page: z.string().regex(/^[/a-zA-Z0-9-]+$/).max(100),
  }).strict().safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid assistant request.' });
    return;
  }
  try {
    const { answer } = await requestPageAssistant(req.userId!, parsed.data.prompt, parsed.data.page);
    res.set('Cache-Control', 'no-store').json({ answer });
  } catch (error) {
    if (!(error instanceof PathFinderError)) throw error;
    res.status(error.status).json({ error: error.message });
  }
});
