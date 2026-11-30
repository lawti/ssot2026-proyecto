import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import {Temporal} from '@js-temporal/polyfill';
import {SignJWT, decodeJwt} from 'jose';
import {createAuthentication, registerAuthApi} from '../dist/backend/auth.js';
import {registerEntityApi} from '../dist/backend/api.js';
import {registerDocenteSearchApi} from '../dist/backend/busqueda-docentes.js';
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

async function start(t, query = async sql => sql.startsWith('WITH stats') ? entityResult([{...user, ...stored}]) : {rows: [user], rowCount: 1}, connect) {
    const app = express();
    const pool = {query, connect};
    const auth = createAuthentication(pool, secret);
    registerAuthApi(app, pool, auth);
    registerEntityApi(app, pool, auth);
    registerDocenteSearchApi(app, pool, auth);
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

function mascaraHorario(dia, bloque, cantidad = 1) {
    const mascara = new Array(336).fill('0');
    for (let offset = 0; offset < cantidad; offset++) mascara[dia * 48 + bloque + offset] = '1';
    return mascara.join('');
}

async function buscarPorHorarioMockeado(t, {fechaInicio, disponibilidad, intervaloSemanas, repeticiones, reglas = [], duracion = 30}) {
    const calls = [];
    const {request} = await start(t, async (sql, values) => {
        calls.push({sql, values});
        if (sql.startsWith('SELECT "id", "usuario", "rol", "version_sesion"')) {
            return {rows: [{...user, rol: 'alumno'}], rowCount: 1};
        }
        if (sql.includes('WITH candidatos AS')) {
            return {rows: [{
                idDocente: 'docente-1', usuario: 'ffg', nombre: 'Ada', apellido: 'Lovelace',
                descripcion: null, materias: ['Álgebra'],
                disponibilidadCoincidente: disponibilidad, duracionDisponibleMinutos: duracion,
            }], rowCount: 1};
        }
        if (sql.includes('AS "fechaInicio"')) return {rows: reglas, rowCount: reglas.length};
        throw new Error(`Consulta inesperada en la prueba: ${sql}`);
    });
    const query = new URLSearchParams({
        fechaInicio,
        disponibilidad,
        duracion: String(duracion),
        intervaloSemanas: String(intervaloSemanas),
        repeticiones: String(repeticiones),
    });
    const response = await request(`/api/alumnos/docentes/horarios?${query}`);
    return {response, calls};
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
    const {request} = await start(t, async (sql, values) => {
        queries.push({sql, values});
        return {rows: [user], rowCount: 1};
    });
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
    assert.ok(!queries.some(q => /FOR UPDATE|BEGIN|COMMIT/.test(q.sql)));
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

test('alumnos can search docentes by name or username and search text stays a SQL parameter', async t => {
    const calls = [];
    const {request} = await start(t, async (sql, values) => {
        calls.push({sql, values});
        if (sql.startsWith('SELECT "id", "usuario", "rol", "version_sesion"')) {
            return {rows: [{...user, rol: 'alumno'}], rowCount: 1};
        }
        return {rows: [{
            usuario: 'ffg', nombre: 'Ada', apellido: 'Lovelace', descripcion: null, materias: ['Álgebra'],
        }], rowCount: 1};
    });
    const searches = [`x'); DROP TABLE "ssot"."usuarios"; --`, 'ffg'];
    for (const search of searches) {
        const response = await request(`/api/alumnos/docentes?q=${encodeURIComponent(search)}`);
        assert.equal(response.status, 200);
        assert.deepEqual(await response.json(), {
            docentes: [{usuario: 'ffg', nombre: 'Ada', apellido: 'Lovelace', descripcion: null, materias: ['Álgebra']}],
        });
    }
    const suggestions = await request('/api/alumnos/docentes?q=ffg&limit=3');
    assert.equal(suggestions.status, 200);
    assert.deepEqual(await suggestions.json(), {
        docentes: [{usuario: 'ffg', nombre: 'Ada', apellido: 'Lovelace', descripcion: null, materias: ['Álgebra']}],
    });

    const queries = calls.filter(({sql}) => sql.includes('concat_ws('));
    assert.equal(queries.length, searches.length + 1);
    for (const [index, query] of queries.slice(0, searches.length).entries()) {
        assert.ok(query.sql.includes('$1'));
        assert.ok(query.sql.includes('OR strpos('));
        assert.ok(query.sql.includes('usuario."usuario"'));
        assert.ok(!query.sql.includes(searches[index]));
        assert.deepEqual(query.values, [searches[index]]);
    }
    assert.match(queries.at(-1).sql, /LIMIT \$2$/);
    assert.deepEqual(queries.at(-1).values, ['ffg', 3]);
    assert.match(queries[0].sql, /ARRAY\(SELECT dictado\."materia" FROM "ssot"\."dictados" AS dictado WHERE dictado\."docente" = docente\."id" ORDER BY dictado\."materia" COLLATE "C"\) AS materias/);

    const invalidLimit = await request('/api/alumnos/docentes?q=ffg&limit=4');
    assert.equal(invalidLimit.status, 400);
    assert.deepEqual(await invalidLimit.json(), {error: 'Límite de sugerencias inválido.'});
    assert.equal(calls.filter(({sql}) => sql.includes('concat_ws(')).length, searches.length + 1);
});

test('non-alumnos cannot search docentes before the search query runs', async t => {
    const calls = [];
    const {request} = await start(t, async (sql, values) => {
        calls.push({sql, values});
        return {rows: [{...user, rol: 'docente'}], rowCount: 1};
    });
    for (const path of [
        '/api/alumnos/docentes?q=Ada',
        '/api/alumnos/docentes/horarios/configuracion',
        `/api/alumnos/docentes/horarios?disponibilidad=${'1'.repeat(336)}&duracion=30`,
        '/api/alumnos/docentes/ffg/reserva',
        '/api/alumnos/reservas',
    ]) {
        const response = await request(path);
        assert.equal(response.status, 403);
        assert.deepEqual(await response.json(), {error: 'No tenés permiso para realizar esta operación.'});
        assert.equal(calls.length, 1);
        assert.ok(calls[0].sql.startsWith('SELECT "id", "usuario", "rol", "version_sesion"'));
        calls.length = 0;
    }
});

test('alumnos can retrieve the selected teacher address', async t => {
    const calls = [];
    const {request} = await start(t, async (sql, values) => {
        calls.push({sql, values});
        if (sql.startsWith('SELECT "id", "usuario", "rol", "version_sesion"')) {
            return {rows: [{...user, rol: 'alumno'}], rowCount: 1};
        }
        return {rows: [{direccion: 'Calle 123'}], rowCount: 1};
    });
    const response = await request('/api/alumnos/docentes/pia.rios/reserva');
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {direccion: 'Calle 123'});
    assert.deepEqual(calls.at(-1).values, ['pia.rios']);
    assert.match(calls.at(-1).sql, /docente\."direccion" AS direccion/);
});

test('class reservation rechecks availability in its transaction before inserting', async t => {
    const fechaInicio = Temporal.Now.plainDateISO().add({days: 1}).toString();
    const fecha = Temporal.PlainDate.from(fechaInicio);
    const disponibilidad = mascaraHorario(fecha.dayOfWeek - 1, 36, 2);
    const requestBody = {
        docenteUsuario: 'pia.rios',
        materia: 'Álgebra',
        fechaInicio,
        horaInicio: '18:00',
        duracionMinutos: 60,
        periodicidad: {intervaloSemanas: 2, repeticiones: 4},
        presencial: false,
        ubicacion: null,
    };
    async function reservar(reglas) {
        const statements = [];
        const connect = async () => ({
            async query(sql, values) {
                statements.push({sql, values});
                if (sql.includes('FOR UPDATE OF docente')) {
                    return {rows: [{id: 'docente-1', direccion: null, disponibilidad}], rowCount: 1};
                }
                if (sql.startsWith('SELECT 1 FROM "ssot"."dictados"')) return {rows: [{}], rowCount: 1};
                if (sql.includes('AS "fechaInicio"')) return {rows: reglas, rowCount: reglas.length};
                return {rows: [], rowCount: 1};
            },
            release() {},
        });
        const {request} = await start(t, async sql => {
            if (sql.startsWith('SELECT "id", "usuario", "rol", "version_sesion"')) {
                return {rows: [{...user, rol: 'alumno'}], rowCount: 1};
            }
            throw new Error(`Consulta inesperada fuera de la transacción: ${sql}`);
        }, connect);
        const response = await request('/api/alumnos/reservas', 'POST', requestBody);
        return {response, statements};
    }

    const reservada = await reservar([]);
    assert.equal(reservada.response.status, 201, JSON.stringify(await reservada.response.clone().json()));
    const body = await reservada.response.json();
    assert.match(body.clase, /^[0-9a-f-]{36}$/);
    assert.deepEqual(body, {clase: body.clase, estado: 'pendiente', estadoParticipante: 'aceptado'});
    const inicio = reservada.statements.findIndex(({sql}) => sql === 'BEGIN');
    const bloqueo = reservada.statements.findIndex(({sql}) => sql.includes('FOR UPDATE OF docente'));
    const verificacion = reservada.statements.findIndex(({sql}) => sql.includes('AS "fechaInicio"'));
    const primeraInsercion = reservada.statements.findIndex(({sql}) => sql.startsWith('INSERT INTO'));
    assert.ok(inicio < bloqueo && bloqueo < verificacion && verificacion < primeraInsercion);
    assert.ok(reservada.statements.find(({sql}) => sql.includes('"ssot"."clases"') && sql.startsWith('INSERT')).values.includes('pendiente'));
    assert.ok(reservada.statements.find(({sql}) => sql.includes('"ssot"."participantes"') && sql.startsWith('INSERT')).values.includes('aceptado'));
    assert.equal(reservada.statements.at(-1).sql, 'COMMIT');

    const ocupada = await reservar([{
        docente: 'docente-1', estado: 'aceptada', fechaInicio, horaInicio: '18:00', horaFin: '19:00',
        intervalo: 1, repeticiones: null, cancelaciones: [],
    }]);
    assert.equal(ocupada.response.status, 409);
    assert.ok(!ocupada.statements.some(({sql}) => sql.startsWith('INSERT INTO')));
    assert.equal(ocupada.statements.at(-1).sql, 'ROLLBACK');
});

test('alumnos receive the backend date configuration and search periodic schedules', async t => {
    const calls = [];
    const {request} = await start(t, async (sql, values) => {
        calls.push({sql, values});
        if (sql.startsWith('SELECT "id", "usuario", "rol", "version_sesion"')) {
            return {rows: [{...user, rol: 'alumno'}], rowCount: 1};
        }
        if (sql.includes('WITH candidatos AS')) {
            return {rows: [{
                idDocente: 'docente-1', usuario: 'ffg', nombre: 'Ada', apellido: 'Lovelace',
                descripcion: null, materias: ['Álgebra'],
                disponibilidadCoincidente: `111${'0'.repeat(333)}`, duracionDisponibleMinutos: 90,
            }], rowCount: 1};
        }
        if (sql.includes('AS "fechaInicio"')) return {rows: [], rowCount: 0};
        throw new Error(`Consulta inesperada en la prueba: ${sql}`);
    });
    const configResponse = await request('/api/alumnos/docentes/horarios/configuracion');
    assert.equal(configResponse.status, 200);
    const config = await configResponse.json();
    assert.deepEqual(config, {
        minimoMinutos: 30, maximoMinutos: 240, pasoMinutos: 30,
        fechaHoy: Temporal.Now.plainDateISO().toString(), semanasVisibles: 2,
    });

    const fechaInicio = Temporal.PlainDate.from(config.fechaHoy).add({days: 1}).toString();
    const disponibilidad = `111${'0'.repeat(333)}`;
    const query = new URLSearchParams({
        fechaInicio, disponibilidad, duracion: '90', intervaloSemanas: '2', repeticiones: '8',
    });
    const response = await request(`/api/alumnos/docentes/horarios?${query}`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
        docentes: [{
            usuario: 'ffg', nombre: 'Ada', apellido: 'Lovelace', descripcion: null, materias: ['Álgebra'],
            disponibilidadCoincidente: disponibilidad, disponibilidadPendiente: '0'.repeat(336),
            duracionDisponibleMinutos: 90,
        }],
    });

    const search = calls.find(({sql}) => sql.includes('WITH candidatos AS'));
    assert.ok(search);
    assert.match(search.sql, /"idDocente"/);
    assert.match(search.sql, /::bit\(336\) & \$1::bit\(336\)/);
    assert.match(search.sql, /bit_count\(\(docente\."disponibilidad"::bit\(336\) & \$1::bit\(336\)\)\) > 0/);
    assert.match(search.sql, /generate_series\(0, 336 - \$2::integer\)/);
    assert.match(search.sql, /inicio\.slot % 48 <= 48 - \$2::integer/);
    assert.match(search.sql, /substring\(candidato\.interseccion FROM dia\.indice \* 48 \+ 1 FOR 48\)/);
    assert.match(search.sql, /regexp_matches\(/);
    assert.match(search.sql, /ARRAY\(SELECT dictado\."materia" FROM "ssot"\."dictados" AS dictado WHERE dictado\."docente" = docente\."id" AND \(cardinality\(\$3::text\[\]\) = 0 OR dictado\."materia" = ANY\(\$3::text\[\]\)\) ORDER BY dictado\."materia" COLLATE "C"\) AS materias/);
    assert.match(search.sql, /cardinality\(\$3::text\[\]\) = 0 OR EXISTS/);
    assert.match(search.sql, /"dictados" AS dictado WHERE dictado\."docente" = docente\."id" AND dictado\."materia" = ANY\(\$3::text\[\]\)/);
    assert.match(search.sql, /interseccion AS "disponibilidadCoincidente"/);
    assert.match(search.sql, /ORDER BY cantidad_bloques_completos DESC, maximo_tramo_bloques DESC, total_bloques DESC/);
    assert.ok(!search.sql.includes(disponibilidad));
    assert.deepEqual(search.values, [disponibilidad, 3, []]);
    const classRules = calls.find(({sql}) => sql.includes('AS "fechaInicio"'));
    assert.ok(classRules);
    assert.match(classRules.sql, /IN \('aceptada', 'pendiente'\)/);
    assert.deepEqual(classRules.values, [['docente-1']]);

    const filteredQuery = new URLSearchParams({
        fechaInicio, disponibilidad, duracion: '90', intervaloSemanas: '2', repeticiones: '8',
    });
    filteredQuery.append('materia', 'Álgebra');
    filteredQuery.append('materia', 'Física');
    const filtered = await request(`/api/alumnos/docentes/horarios?${filteredQuery}`);
    assert.equal(filtered.status, 200);
    const filteredSearch = calls.filter(({sql}) => sql.includes('WITH candidatos AS')).at(-1);
    assert.ok(filteredSearch);
    assert.deepEqual(filteredSearch.values, [disponibilidad, 3, ['Álgebra', 'Física']]);

    for (const duracion of ['29', '241', '45', 'abc']) {
        const invalidQuery = new URLSearchParams({
            fechaInicio, disponibilidad, duracion, intervaloSemanas: '2', repeticiones: '8',
        });
        const invalid = await request(`/api/alumnos/docentes/horarios?${invalidQuery}`);
        assert.equal(invalid.status, 400, `duracion=${duracion}`);
        assert.deepEqual(await invalid.json(), {error: 'Duración de clase inválida.'});
    }
    const invalidScheduleQuery = new URLSearchParams({
        fechaInicio, disponibilidad: 'x'.repeat(336), duracion: '90', intervaloSemanas: '2', repeticiones: '8',
    });
    const invalidSchedule = await request(`/api/alumnos/docentes/horarios?${invalidScheduleQuery}`);
    assert.equal(invalidSchedule.status, 400);
    assert.deepEqual(await invalidSchedule.json(), {error: 'Horario de búsqueda inválido.'});
    const invalidMateriaQuery = new URLSearchParams({
        fechaInicio, disponibilidad, duracion: '90', intervaloSemanas: '2', repeticiones: '8', materia: '',
    });
    const invalidMateria = await request(`/api/alumnos/docentes/horarios?${invalidMateriaQuery}`);
    assert.equal(invalidMateria.status, 400);
    assert.deepEqual(await invalidMateria.json(), {error: 'Materias de búsqueda inválidas.'});

    const hoy = Temporal.PlainDate.from(config.fechaHoy);
    for (const fecha of [hoy.toString(), hoy.subtract({days: 1}).toString(), '2026-02-31']) {
        const invalidDateQuery = new URLSearchParams({
            fechaInicio: fecha, disponibilidad, duracion: '90', intervaloSemanas: '2', repeticiones: '8',
        });
        const invalidDate = await request(`/api/alumnos/docentes/horarios?${invalidDateQuery}`);
        assert.equal(invalidDate.status, 400);
        assert.deepEqual(await invalidDate.json(), {
            error: fecha === '2026-02-31' ? 'Fecha de inicio inválida.' : 'La fecha de inicio debe ser posterior a hoy.',
        });
    }
    for (const [intervaloSemanas, repeticiones] of [['0', '8'], ['2', '0'], ['2', 'infinito']]) {
        const invalidPeriodQuery = new URLSearchParams({
            fechaInicio, disponibilidad, duracion: '90', intervaloSemanas, repeticiones,
        });
        const invalidPeriod = await request(`/api/alumnos/docentes/horarios?${invalidPeriodQuery}`);
        assert.equal(invalidPeriod.status, 400);
    }
    assert.equal(calls.filter(({sql}) => sql.includes('WITH candidatos AS')).length, 2);

    const emptyQuery = new URLSearchParams({
        fechaInicio, disponibilidad: '0'.repeat(336), duracion: '30', intervaloSemanas: '1', repeticiones: 'null',
    });
    const empty = await request(`/api/alumnos/docentes/horarios?${emptyQuery}`);
    assert.equal(empty.status, 200);
    assert.deepEqual(await empty.json(), {docentes: []});
    assert.equal(calls.filter(({sql}) => sql.includes('WITH candidatos AS')).length, 2);
});

test('accepted series block periodic slots while pending and cancelled occurrences are handled separately', async t => {
    const fecha = Temporal.Now.plainDateISO().add({days: 1});
    const disponibilidad = mascaraHorario(fecha.dayOfWeek - 1, 18);
    const regla = {
        docente: 'docente-1', estado: 'aceptada', fechaInicio: fecha.toString(),
        horaInicio: '09:00:00', horaFin: '10:00:00', intervalo: 2, repeticiones: null, cancelaciones: [],
    };

    const bloqueada = await buscarPorHorarioMockeado(t, {
        fechaInicio: fecha.toString(), disponibilidad, intervaloSemanas: 1, repeticiones: 4, reglas: [regla],
    });
    assert.equal(bloqueada.response.status, 200);
    assert.deepEqual(await bloqueada.response.json(), {docentes: []});

    const pendiente = await buscarPorHorarioMockeado(t, {
        fechaInicio: fecha.toString(), disponibilidad, intervaloSemanas: 1, repeticiones: 4,
        reglas: [{...regla, estado: 'pendiente'}],
    });
    assert.equal(pendiente.response.status, 200);
    assert.deepEqual(await pendiente.response.json(), {
        docentes: [{
            usuario: 'ffg', nombre: 'Ada', apellido: 'Lovelace', descripcion: null, materias: ['Álgebra'],
            disponibilidadCoincidente: disponibilidad, disponibilidadPendiente: disponibilidad,
            duracionDisponibleMinutos: 30,
        }],
    });

    const cancelada = await buscarPorHorarioMockeado(t, {
        fechaInicio: fecha.toString(), disponibilidad, intervaloSemanas: 1, repeticiones: 1,
        reglas: [{
            ...regla, intervalo: 1, repeticiones: 1, cancelaciones: [fecha.toString()],
        }],
    });
    assert.equal(cancelada.response.status, 200);
    assert.equal((await cancelada.response.json()).docentes.length, 1);

    const faseAlternada = await buscarPorHorarioMockeado(t, {
        fechaInicio: fecha.toString(), disponibilidad, intervaloSemanas: 2, repeticiones: 'null',
        reglas: [{
            ...regla,
            fechaInicio: fecha.add({weeks: 1}).toString(),
            repeticiones: null,
        }],
    });
    assert.equal(faseAlternada.response.status, 200);
    assert.equal((await faseAlternada.response.json()).docentes.length, 1);
});
