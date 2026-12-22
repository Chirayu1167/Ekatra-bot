import type { Request, RequestHandler } from 'express';
import { z } from 'zod';
import { BadRequestError, NotFoundError } from '../errors';
import { principal } from '../middleware/adminAuth';
import type { AdminAuthService } from '../services/adminAuth.service';
import type { ChatService } from '../services/chat.service';
import { orgId } from './admin.controller';

/** Chat History for the admin console. */
const listQuery = z.object({
  search: z.string().max(60).optional(),
  filter: z.enum(['all', 'attention']).default('all'),
  platform: z.enum(['whatsapp', 'telegram']).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(30),
});

const idOf = (req: Request): number => {
  const raw = req.params['id'];
  if (typeof raw !== 'string' || !/^\d+$/.test(raw)) throw new NotFoundError();
  return Number(raw);
};

export function createChatController({ auth, chats }: { auth: AdminAuthService; chats: ChatService }) {
  const audit = (req: Request, action: string, target: string) => auth.recordAudit(principal(req).userId, orgId(req), action, target);
  return {
    list: (async (req, res) => {
      const q = listQuery.safeParse(req.query);
      if (!q.success) throw new BadRequestError('Invalid query');
      const { search, filter, platform, page, pageSize } = q.data;
      const result = await chats.list(orgId(req), {
        ...(search ? { search } : {}),
        attention: filter === 'attention',
        ...(platform ? { platform } : {}),
        limit: pageSize,
        offset: (page - 1) * pageSize,
      });
      res.json({ ...result, page, pageSize });
    }) satisfies RequestHandler,
    get: (async (req, res) => {
      res.json(await chats.conversation(orgId(req), idOf(req)));
    }) satisfies RequestHandler,
    reply: (async (req, res) => {
      const id = idOf(req);
      const body = z.object({ text: z.string() }).safeParse(req.body);
      if (!body.success) throw new BadRequestError('Write a message first');
      const result = await chats.reply(orgId(req), id, body.data.text);
      await audit(req, 'chat.reply', `chat:${id}`);
      res.status(201).json(result);
    }) satisfies RequestHandler,
    resolve: (async (req, res) => {
      const id = idOf(req);
      await chats.resolve(orgId(req), id, principal(req).userId);
      await audit(req, 'chat.resolve', `chat:${id}`);
      res.json({ resolved: true });
    }) satisfies RequestHandler,
  };
}
