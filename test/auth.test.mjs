import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import {SignJWT, decodeJwt} from 'jose';
import {createAuthentication, registerAuthApi} from '../dist/backend/auth.js';
import {registerEntityApi} from '../dist/backend/api.js';
import {hashPassword, verifyPassword, createRecoveryCodes, hashRecoveryCode} from '../dist/backend/credentials.js';
import {myContext} from '../dist/backend/system.js';
import {entityResult} from './helpers/entity-result.mjs';

const secret = 'test-only-signing-key-with-at-least-32-bytes';
const password = 'test-password-with-enough-length';
const user = {id: 'admin-id', usuario: 'admin', rol: 'administrador', version_sesion: 'version-1'};
// what the usuarios table holds for that account, readable through the API
const stored = {id: user.id, usuario: user.usuario, nombre: 'Ada', apellido: 'Lovelace', email: null, telefono: null,
    fecha_nacimiento: null, rol: user.rol};
// every public input of a new account except the password
const nuevo = {usuario: 'nuevo', nombre: 'Pía', apellido: 'Ríos', email: null, telefono: null, fecha_nacimiento: null, rol: 'docente'};
const passwordHash = await hashPassword(password);

async function start(t, query = async sql => sql.startsWith('WITH stats') ? entityResult([{...user, ...stored}]) : {rows: [user], rowCount: 1}, connect, publish = () => {}) {
    const app = express();
    const pool = {query, connect: connect ?? (async () => ({query, release() {}}))};
    const auth = createAuthentication(pool, secret);
    registerAuthApi(app, pool, auth);
    registerEntityApi(app, pool, auth, publish);
    const server = await new Promise(resolve => {
        const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
    });
    t.after(() => new Promise(resolve => server.close(resolve)));
    const base = `http://127.0.0.1:${server.address().port}`;
    const token = (await auth.issueToken(user)).token;
    return {
        token, auth,
        request: (path, method = 'GET', body, jwt = token) => fetch(base + path, {method,
            headers: {'Content-Type': 'application/json', ...(jwt ? {Authorization: `Bearer ${jwt}`} : {})},
            ...(body === undefined ? {} : {body: JSON.stringify(body)}),
        }),
    };
}

test('passwords are salted, verifiable and never stored as plaintext; recovery codes have 128 random bits', async () => {
    const otherHash = await hashPassword(password);
    assert.notEqual(otherHash, passwordHash);
    assert.ok(!passwordHash.includes(password));
    assert.equal(await verifyPassword(password, passwordHash), true);
    assert.equal(await verifyPassword('wrong-password', passwordHash), false);
    assert.equal(await verifyPassword(password, 'malformed'), false);
    const {codes, hashes} = createRecoveryCodes();
    assert.equal(new Set(codes).size, 8);
    for (const code of codes) {
        assert.match(code, /^[a-f0-9]{8}(?:-[a-f0-9]{8}){3}$/);
        assert.ok(!hashes.includes(code));
        assert.ok(JSON.parse(hashes).includes(hashRecoveryCode(code)));
    }
});

test('JWT configuration rejects a missing/short signing secret', () => {
    assert.throws(() => createAuthentication({}, ''), /JWT_SECRET/);
    assert.throws(() => createAuthentication({}, 'short'), /JWT_SECRET/);
});

test('password inputs use the type behaviour and report validation problems under the public input name', async t => {
    assert.equal(myContext.behaviours.password.check('x'.repeat(11)), false);
    assert.equal(myContext.behaviours.password.check('x'.repeat(12)), true);
    assert.equal(myContext.behaviours.password.check('x'.repeat(128)), true);
    assert.equal(myContext.behaviours.password.check('x'.repeat(129)), false);
    const queries = [];
    const {request} = await start(t, async sql => { queries.push(sql); return {rows: [user]}; });
    for (const contrasena of ['short', 'x'.repeat(129), 123]) {
        const response = await request('/api/entities/usuarios', 'POST', {...nuevo, contrasena});
        assert.equal(response.status, 400);
        const body = await response.json();
        assert.ok(body.problems.some(problem => problem.field === 'contrasena' && problem.details.type === 'password'));
    }
    assert.ok(queries.every(sql => !sql.startsWith('INSERT')));
});

test('anonymous access to all entity operations fails before touching the database', async t => {
    const {request} = await start(t, () => { throw new Error('Unexpected query'); });
    for (const method of ['GET', 'POST', 'PUT', 'DELETE']) {
        for (const path of ['/api/entities', '/api/entities/usuarios', '/api/entities/materias', '/api/entities/materias/delete-check', '/api/entities/materias/bulk-delete']) {
            const result = await request(path, method, method === 'GET' ? undefined : {}, '');
            assert.equal(result.status, 401);
            assert.equal(typeof (await result.json()).error, 'string');
        }
    }
});

test('JWT verification rejects tampering, wrong keys, algorithms, audience, issuer, expiration and missing claims', async t => {
    const {request, token} = await start(t, () => { throw new Error('JWT must be rejected before querying'); });
    const key = new TextEncoder().encode(secret);
    const claims = {sub: user.id, ver: user.version_sesion, iss: 'ssot2026', aud: 'ssot2026-api', iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 900};
    const sign = (payload, signingKey = key, alg = 'HS256') => new SignJWT(payload).setProtectedHeader({alg, typ: 'JWT'}).sign(signingKey);
    const {exp: _exp, ...withoutExpiration} = claims;
    const invalid = [
        'bad', token.slice(0, -5) + 'xxxxx',
        Buffer.from('{"alg":"none","typ":"JWT"}').toString('base64url') + '.' + Buffer.from(JSON.stringify(claims)).toString('base64url') + '.',
        await sign(claims, new TextEncoder().encode('another-test-only-key-of-at-least-32-bytes')),
        await sign(claims, new Uint8Array(64), 'HS512'),
        await sign({...claims, aud: 'another-app'}), await sign({...claims, iss: 'another-issuer'}),
        await sign({...claims, exp: claims.iat - 1}), await sign(withoutExpiration),
        await sign({...claims, sub: 7}), await sign({...claims, ver: 1}),
    ];
    for (const jwt of invalid) assert.equal((await request('/api/entities', 'GET', undefined, jwt)).status, 401);
});

test('login is public, normalizes usernames, returns a JWT and safe identity with role, and disables caching', async t => {
    const queries = [];
    const {request} = await start(t, async (sql, values) => {
        queries.push({sql, values});
        return {rows: [{...user, contrasena_hash: passwordHash}]};
    });
    const response = await request('/api/auth/login', 'POST', {usuario: 'ADMIN', contrasena: password}, '');
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const result = await response.json();
    assert.equal(result.expiresIn, 86400);
    const claims = decodeJwt(result.token);
    assert.equal(claims.exp - claims.iat, 86400);
    assert.deepEqual(result.user, {id: user.id, usuario: user.usuario, rol: user.rol});
    assert.equal(result.token.split('.').length, 3);
    assert.ok(!JSON.stringify(result).includes(passwordHash));
    assert.deepEqual(queries[0].values, ['admin']);
    const currentUser = await request('/api/auth/me', 'GET', undefined, result.token);
    assert.equal(currentUser.status, 200);
    assert.deepEqual(await currentUser.json(), {id: user.id, usuario: user.usuario, rol: user.rol});
});

test('session age is absolute: accepted near one day and rejected past it even with a later exp', async t => {
    const {request} = await start(t);
    const now = Math.floor(Date.now() / 1000);
    const token = age => new SignJWT({ver: user.version_sesion})
        .setProtectedHeader({alg: 'HS256', typ: 'JWT'}).setSubject(user.id)
        .setIssuer('ssot2026').setAudience('ssot2026-api').setIssuedAt(now - age)
        .setExpirationTime(now + 3600).sign(new TextEncoder().encode(secret));
    assert.equal((await request('/api/auth/me', 'GET', undefined, await token(86340))).status, 200);
    assert.equal((await request('/api/auth/me', 'GET', undefined, await token(86401))).status, 401);
});

test('bad credentials and missing users return the same error without disclosing secrets', async t => {
    for (const rows of [[], [{...user, contrasena_hash: passwordHash}]]) {
        const {request} = await start(t, async () => ({rows}));
        for (const credentials of [
            {usuario: 'admin', contrasena: 'incorrect-long-password'},
            {usuario: 'admin', contrasena: 'short'},
            {usuario: 'invalid@username', contrasena: password},
            {usuario: 'admin', contrasena: 123},
        ]) {
            const response = await request('/api/auth/login', 'POST', credentials, '');
            assert.equal(response.status, 401);
            assert.deepEqual(await response.json(), {error: 'No existe usuario con esas credenciales.'});
        }
    }
});

test('revoked and deleted accounts cannot use an otherwise valid JWT', async t => {
    for (const rows of [[], [{...user, version_sesion: 'new-version'}]]) {
        const {request} = await start(t, async () => ({rows}));
        assert.equal((await request('/api/entities')).status, 401);
    }
});

test('administrators discover and administer users through ordinary CRUD, including themselves', async t => {
    const {request} = await start(t);
    const discovery = await request('/api/entities');
    assert.equal(discovery.status, 200);
    assert.ok((await discovery.json()).some(entity => entity.name === 'usuarios'));
    assert.equal((await request('/api/entities/usuarios')).status, 200);
    assert.equal((await request('/api/entities/usuarios', 'POST', {...nuevo, usuario: 'another', contrasena: password})).status, 204);
    assert.equal((await request('/api/entities/usuarios', 'PUT', {key: {id: user.id}, row: {...nuevo, usuario: 'renamed'}, version: '1'})).status, 204);
    assert.equal((await request('/api/entities/usuarios', 'DELETE', {id: user.id})).status, 204);
});

test('column security excludes secrets from SELECT, response metadata and rows, including unexpected extra database fields', async t => {
    let selection;
    const {request} = await start(t, async sql => {
        if (sql.includes('WHERE "id" = $1')) return {rows: [user]};
        selection = sql;
        return entityResult([{...user, ...stored, contrasena_hash: 'private-hash', recuperacion_hashes: 'private-codes'}]);
    });
    const response = await request('/api/entities/usuarios');
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.deepEqual(body.rows, [stored]);
    assert.deepEqual(body.columns.map(c => c.name), ['usuario', 'nombre', 'apellido', 'email', 'telefono', 'fecha_nacimiento', 'rol']);
    assert.deepEqual(body.pk, ['id']);
    assert.deepEqual(body.inputs.map(c => c.name), ['usuario', 'nombre', 'apellido', 'email', 'telefono', 'fecha_nacimiento', 'rol', 'contrasena']);
    const contrasena = body.inputs.at(-1);
    assert.equal(contrasena.type, 'password');
    assert.deepEqual(contrasena.constraints, {minLength: 12, maxLength: 128});
    assert.equal(contrasena.optionalOnUpdate, true);
    assert.doesNotMatch(selection, /contrasena|recuperacion|version_sesion|SELECT \*/);
    assert.doesNotMatch(JSON.stringify(body), /private-|contrasena_hash|recuperacion|version_sesion/);
});

test('column security rejects writes to generated ids, password hashes, recovery hashes and session versions', async t => {
    const {request} = await start(t);
    const row = {...nuevo, contrasena: password};
    // the same row without the attacker field is accepted, so each 400 comes from that field
    assert.equal((await request('/api/entities/usuarios', 'POST', row)).status, 204);
    for (const field of ['id', 'contrasena_hash', 'recuperacion_hashes', 'version_sesion']) {
        assert.equal((await request('/api/entities/usuarios', 'POST', {...row, [field]: 'attacker-value'})).status, 400);
        assert.equal((await request('/api/entities/usuarios', 'PUT', {key: {id: 'other'}, row: {...row, [field]: 'attacker-value'}, version: '1'})).status, 400);
    }
});

test('generic CRUD creates users with server-generated ids, hashed passwords and no recoverable plaintext', async t => {
    const queries = [];
    const published = [];
    const {request} = await start(t, async (sql, values) => {
        queries.push({sql, values});
        return {rows: [user], rowCount: 1};
    }, undefined, name => published.push(name));
    const response = await request('/api/entities/usuarios', 'POST', {...nuevo, usuario: 'NUEVO', contrasena: password});
    assert.equal(response.status, 204);
    const inserted = queries.find(q => q.sql.startsWith('INSERT'));
    const names = inserted.sql.match(/\(([^)]+)\)/)[1].split(', ').map(name => name.replaceAll('"', ''));
    const row = Object.fromEntries(names.map((name, i) => [name, inserted.values[i]]));
    assert.equal(row.usuario, 'nuevo');
    assert.equal(await verifyPassword(password, row.contrasena_hash), true);
    assert.ok(!inserted.values.includes(password));
    assert.equal(row.recuperacion_hashes, '[]');
    assert.equal(typeof row.id, 'string');
    assert.deepEqual(queries.filter(q => !q.sql.startsWith('SELECT')).map(q => q.sql.split(' (')[0]), [
        'BEGIN', 'INSERT INTO "ssot"."usuarios"', 'INSERT INTO "ssot"."docentes"', 'COMMIT',
    ]);
    const profileInsert = queries.find(q => q.sql.startsWith('INSERT INTO "ssot"."docentes"'));
    const profileColumns = profileInsert.sql.match(/\(([^)]+)\)/)[1].split(', ').map(name => name.replaceAll('"', ''));
    const profile = Object.fromEntries(profileColumns.map((name, i) => [name, profileInsert.values[i]]));
    assert.deepEqual(profile, {id: row.id, rol: 'docente', disponibilidad: null, descripcion: null, direccion: null, zona: null});
    assert.deepEqual(published, ['docentes', 'usuarios']);
});

test('creating an alumno also creates its subtype in the same transaction', async t => {
    const queries = [];
    const published = [];
    const {request} = await start(t, async (sql, values) => {
        queries.push({sql, values});
        return {rows: [user], rowCount: 1};
    }, undefined, name => published.push(name));
    const response = await request('/api/entities/usuarios', 'POST', {...nuevo, rol: 'alumno', contrasena: password});
    assert.equal(response.status, 204);
    assert.deepEqual(queries.filter(q => !q.sql.startsWith('SELECT')).map(q => q.sql.split(' (')[0]), [
        'BEGIN', 'INSERT INTO "ssot"."usuarios"', 'INSERT INTO "ssot"."alumnos"', 'COMMIT',
    ]);
    const userInsert = queries.find(q => q.sql.startsWith('INSERT INTO "ssot"."usuarios"'));
    const userColumns = userInsert.sql.match(/\(([^)]+)\)/)[1].split(', ').map(name => name.replaceAll('"', ''));
    const createdUser = Object.fromEntries(userColumns.map((name, i) => [name, userInsert.values[i]]));
    const profileInsert = queries.find(q => q.sql.startsWith('INSERT INTO "ssot"."alumnos"'));
    const profileColumns = profileInsert.sql.match(/\(([^)]+)\)/)[1].split(', ').map(name => name.replaceAll('"', ''));
    const profile = Object.fromEntries(profileColumns.map((name, i) => [name, profileInsert.values[i]]));
    assert.deepEqual(profile, {id: createdUser.id, rol: 'alumno', nivel_academico: null});
    assert.deepEqual(published, ['alumnos', 'usuarios']);
});

test('a failed subtype insert rolls back user creation', async t => {
    const statements = [];
    const {request} = await start(t, undefined, async () => ({
        async query(sql, values) {
            statements.push({sql, values});
            if (sql.startsWith('INSERT INTO "ssot"."docentes"')) throw Object.assign(new Error('foreign key failure'), {code: '23503'});
            return {rows: [], rowCount: 1};
        },
        release() {},
    }));
    const response = await request('/api/entities/usuarios', 'POST', {...nuevo, contrasena: password});
    assert.equal(response.status, 409);
    assert.deepEqual(statements.map(({sql}) => sql.split(' (')[0]), [
        'BEGIN', 'INSERT INTO "ssot"."usuarios"', 'INSERT INTO "ssot"."docentes"', 'ROLLBACK',
    ]);
});

test('the role is a single SSOT enum: no extra role flags or activation states, no unknown roles', async t => {
    const {request} = await start(t);
    assert.equal((await request('/api/entities/usuarios', 'POST', {...nuevo, contrasena: password, rol: 'admin'})).status, 400);
    for (const field of ['administrador', 'activo']) {
        assert.equal((await request('/api/entities/usuarios', 'POST', {...nuevo, contrasena: password, [field]: true})).status, 400);
        assert.equal((await request('/api/entities/usuarios', 'PUT', {key: {id: user.id}, row: {...nuevo, [field]: true}, version: '1'})).status, 400);
    }
});

test('anonymous authentication operations limit repeated attempts', async t => {
    const {request} = await start(t, () => { throw new Error('Malformed input must not query'); });
    for (let index = 0; index < 20; index++) assert.equal((await request('/api/auth/login', 'POST', {}, '')).status, 400);
    const response = await request('/api/auth/recover', 'POST', {}, '');
    assert.equal(response.status, 429);
    assert.ok(Number(response.headers.get('retry-after')) > 0);
});

test('the spreadsheet API is for administrators: alumnos and docentes get 403 before any table is touched', async t => {
    for (const rol of ['alumno', 'docente']) {
        const queries = [];
        const {request} = await start(t, async sql => { queries.push(sql); return {rows: [{...user, rol}], rowCount: 1}; });
        for (const [path, method, body] of [
            ['/api/entities', 'GET'], ['/api/entities/usuarios', 'GET'],
            ['/api/entities/usuarios', 'POST', {...nuevo, contrasena: password}],
            ['/api/entities/usuarios', 'PUT', {key: {id: user.id}, row: nuevo, version: '1'}],
            ['/api/entities/usuarios', 'DELETE', {id: user.id}],
            ['/api/entities/materias/delete-check', 'POST', {keys: [{materia: 'Álgebra'}]}],
            ['/api/entities/materias/bulk-delete', 'POST', {keys: [{materia: 'Álgebra'}]}],
        ]) {
            const response = await request(path, method, body);
            assert.equal(response.status, 403, `${rol} ${method} ${path}`);
            assert.deepEqual(await response.json(), {error: 'No tenés permiso para realizar esta operación.'});
        }
        // only the session lookup ran; the role is read from the database on every request
        assert.ok(queries.every(sql => /^SELECT .* FROM "ssot"\."usuarios" WHERE "id" = \$1$/.test(sql)), queries.join('\n'));
        // their own account operations stay available
        assert.equal((await request('/api/auth/me')).status, 200);
    }
});
