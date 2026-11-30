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
catalogQuestionRouter.post('/:catalog/assistant/question', requireAssistantKey, async (req, res) => {
  const endpoint = req.params.catalog;
  const parsed = z.object({ prompt: pagePrompt }).strict().safeParse(req.body);
  if (!Object.hasOwn(catalogEndpoints, endpoint) || (endpoint === 'components' && !cadDesignEnabled())) {
    res.sendStatus(404);
    return;
  }
  if (!parsed.success) { res.status(400).json({ error: 'Invalid assistant request.' }); return; }
  try {
    const { answer } = await requestPageAssistant(req.userId!, parsed.data.prompt, '/materials', catalogEndpoints[endpoint], true);
    res.set('Cache-Control', 'no-store').json({ answer });
  } catch (error) {
    if (!(error instanceof PathFinderError)) throw error;
    res.status(error.status).json({ error: error.message });
  }
});

pageAssistantRouter.post('/page', authenticate, loadCurrentUserRole, requireAssistantKey, async (req, res) => {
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
