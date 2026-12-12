import express from 'express';
import request from 'supertest';
import { auth } from '../../src/middlewares/auth.js';
import { getUserDao } from '../../src/dao/index.js';
import { initRoutes } from '../../src/routes/index.js';
import { createUserToken } from '../utils/testHelpers.js';

jest.mock('openid-client', () => ({}));

describe('dashboard management access', () => {
  const app = express();
  const member = createUserToken('member');
  const admin = createUserToken('admin', true);

  beforeAll(async () => {
    jest.spyOn(getUserDao(), 'findByUsername').mockImplementation(async (username) => ({
      username,
      password: 'unused',
      isAdmin: username === 'admin',
    }));
    app.use('/api', express.json(), auth);
    await initRoutes(app);
  });

  afterAll(() => {
    jest.restoreAllMocks();
  });

  it.each([
    '/api/market/catalog',
    '/api/market/servers',
    '/api/market/categories',
    '/api/cloud/servers',
    '/api/cloud/servers/example/tools',
    '/api/registry/servers',
  ])('denies an authenticated member on %s', async (path) => {
    await request(app).get(path).set('x-auth-token', member).expect(403);
  });

  it('lets an administrator browse the local catalog', async () => {
    const { body } = await request(app)
      .get('/api/market/categories')
      .set('x-auth-token', admin)
      .expect(200);
    expect(body.success).toBe(true);
  });

  it.each(['deny', 'allow'])('reports %s for all three catalogs', async (state) => {
    const { body } = await request(app)
      .get('/api/auth/capabilities')
      .set('x-auth-token', state === 'allow' ? admin : member)
      .expect(200);
    expect(body.data.actions).toMatchObject({
      'market.read': state,
      'cloud.read': state,
      'registry.read': state,
    });
  });

  it('restricts group membership updates to admins and requires the previous member list', async () => {
    const dao = getUserDao();
    jest.spyOn(dao, 'findAll').mockResolvedValue([
      { username: 'admin', password: 'unused', isAdmin: true },
      { username: 'member', password: 'unused' },
    ]);
    const write = jest.spyOn(dao, 'changeGroupMembers').mockResolvedValue(undefined);
    const save = (token: string, body: object) =>
      request(app).put('/api/users/groups/members').set('x-auth-token', token).send(body);
    const input = { name: '研发组', members: ['member'], previousMembers: [] };
    await save(member, input).expect(403);
    await save(admin, { name: '研发组', members: [] }).expect(400);
    await save(admin, { ...input, name: '  ' }).expect(400);
    await save(admin, { ...input, members: ['missing'] }).expect(409);
    expect(write).not.toHaveBeenCalled();
    await save(admin, input).expect(200);
    expect(write).toHaveBeenCalledWith('研发组', ['member'], []);
  });
});
