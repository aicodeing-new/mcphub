import crypto from 'crypto';
import { Request } from 'express';
import {
  createUser,
  findUserByUsername,
  findUserByEmail,
  findUserBySsoUserId,
} from '../models/User.js';
import { IUser } from '../types/index.js';
import { getBetterAuthRuntimeConfig } from './betterAuthConfig.js';
import { getUserDao } from '../dao/index.js';
import { isForwardAuthUser } from './forwardAuthService.js';
import { logger } from '../utils/logger.js';
import { feishuUsernameCandidates } from '../utils/username.js';
import { isRegistrationUsernameReserved } from './registrationService.js';

export const getBetterAuthSession = async (req: Request): Promise<any | null> => {
  if (!(await getBetterAuthRuntimeConfig()).enabled) {
    return null;
  }

  try {
    const [{ auth }, { fromNodeHeaders }] = await Promise.all([
      import('../betterAuth.js'),
      import('better-auth/node'),
    ]);
    const headers = fromNodeHeaders(req.headers);
    const session = await auth.api.getSession({ headers });
    return session || null;
  } catch (error) {
    logger.warn('Better Auth session lookup failed:', error);
    return null;
  }
};

// Forward-auth users belong to the upstream gateway's identity provider and are
// never adopted by a Better Auth login.
const rejectForwardAuthUser = (user: IUser | undefined): IUser | null | undefined => {
  if (user && isForwardAuthUser(user)) {
    logger.warn(
      `Better Auth login refused: user "${user.username}" is bound to a forward-auth identity`,
    );
    return null;
  }
  return user;
};

export const resolveBetterAuthUser = async (req: Request): Promise<IUser | null> => {
  const session = await getBetterAuthSession(req);
  if (!session) {
    return null;
  }

  const sessionCreatedAt = new Date(session.session?.createdAt).getTime();
  const isAvailable = (user: IUser) =>
    !user.disabled && (!user.suspendedAt || sessionCreatedAt > Date.parse(user.suspendedAt));

  // Better Auth user.id is stable — linked to OIDC sub via account.accountId.
  // Require a non-empty ssoUserId; never fall back to email or username adoption.
  const ssoUserId = typeof session.user?.id === 'string' ? session.user.id : '';
  if (!ssoUserId.trim()) {
    logger.warn('Better Auth login refused: session has no usable user ID');
    return null;
  }

  const email =
    typeof session.user?.email === 'string' && session.user.email ? session.user.email : undefined;

  // Priority 1: strict ssoUserId match (stable, survives email changes)
  const ssoMatch = rejectForwardAuthUser(await findUserBySsoUserId(ssoUserId));
  if (ssoMatch === null) {
    return null;
  }
  if (ssoMatch) {
    if (!isAvailable(ssoMatch)) return null;
    // Backfill email if missing
    if (email && !ssoMatch.email) {
      try {
        const userDao = getUserDao();
        await userDao.update(ssoMatch.username, { email });
      } catch (backfillError) {
        logger.warn('Email backfill failed (non-critical):', backfillError);
      }
    }
    return ssoMatch;
  }

  const runtimeConfig = await getBetterAuthRuntimeConfig();
  if (runtimeConfig.disableAutoCreate) return null;

  let feishuProfile = false;
  let candidates: string[] = [email || session.user?.name || ssoUserId];
  if (runtimeConfig.providers?.feishu?.enabled) {
    const { auth } = await import('../betterAuth.js');
    const { adapter } = await auth.$context;
    const feishu = await adapter.findOne({
      model: 'account',
      where: [
        { field: 'userId', value: ssoUserId },
        { field: 'providerId', value: 'feishu' },
      ],
      select: ['id'],
    });
    if (feishu) {
      feishuProfile = true;
      if (typeof session.user.name !== 'string' || !session.user.name.trim()) return null;
      candidates = feishuUsernameCandidates(session.user.name, ssoUserId);
    }
  }

  const concurrentLogin = async () => {
    const user = rejectForwardAuthUser(await findUserBySsoUserId(ssoUserId));
    return user && isAvailable(user) ? user : null;
  };

  // Identical Feishu names can represent different people. Only a matching SSO ID
  // can reclaim an account. A colliding email never authorizes a second account.
  for (const username of candidates) {
    if (await findUserByUsername(username)) {
      const concurrent = await concurrentLogin();
      if (concurrent) return concurrent;
      continue;
    }
    if (feishuProfile && (await isRegistrationUsernameReserved(username))) continue;
    if (email && (await findUserByEmail(email))) return concurrentLogin();
    const created = await createUser({
      username,
      password: crypto.randomUUID(),
      isAdmin: false,
      email,
      ssoUserId,
    });
    if (created) return created;
    const concurrent = await concurrentLogin();
    if (concurrent) return concurrent;
    // A different Feishu user may have claimed this name during createUser.
    if (username === candidates[candidates.length - 1] || !(await findUserByUsername(username)))
      return null;
  }
  return null;
};
