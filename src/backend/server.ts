import express from 'express';
import {fileURLToPath} from 'node:url';
import {Pool} from 'pg';
import {databaseConfig} from './database.js';
import {registerEntityApi} from './api.js';
import {createAuthentication, registerAuthApi} from './auth.js';
import {asegurarMateriaLibre, initializeUsers, reportInitialization} from './bootstrap.js';
import {completarModalidades} from './modalidades.js';
import {registerEntityEvents} from './entity-events.js';
import {registerLandingApi} from './landing.js';
import {registerRegistroApi} from './registro.js';
import {registerDocenteSearchApi} from './busqueda-docentes.js';
import {registerAmistadesApi} from './amistades.js';
import {registerPerfilDocenteApi} from './perfil-docente.js';
import {registerPerfilApi} from './perfil.js';
import {registerSolicitudesMateriasApi} from './solicitudes-materias.js';
import {registerDocenteClassesApi} from './clases-docentes.js';
import {registerAlumnoClassesApi} from './clases-alumnos.js';
import {registerAvisosClasesApi} from './avisos-clases.js';
import {registerAccountDeletionApi} from './account-deletion.js';

const pool = new Pool(databaseConfig);
const app = express();
app.use(express.json());
const auth = createAuthentication(pool);
const publish = registerEntityEvents(app, auth);
registerAuthApi(app, pool, auth);
registerAccountDeletionApi(app, pool, auth, publish);
registerRegistroApi(app, pool, auth);
registerAmistadesApi(app, pool, auth);
registerAlumnoClassesApi(app, pool, auth, publish);
registerAvisosClasesApi(app, pool, auth);
registerDocenteSearchApi(app, pool, auth);
registerSolicitudesMateriasApi(app, pool, auth, publish);
registerDocenteClassesApi(app, pool, auth, publish);
registerPerfilDocenteApi(app, pool, auth, publish);
registerPerfilApi(app, pool, auth, publish);
registerEntityApi(app, pool, auth, publish);
registerLandingApi(app);

app.get('/health', async (_, res) => {
    await pool.query('SELECT 1');
    res.json({ok: true});
});
app.get('/menu', (_, res) => { res.redirect('/'); });
app.get('/landing', (_, res) => { res.sendFile('landing.html', {root: fileURLToPath(new URL('../../src/frontend/public', import.meta.url))}); });
app.use('/assets', express.static(fileURLToPath(new URL('../frontend', import.meta.url))));
app.use(express.static(fileURLToPath(new URL('../../src/frontend/public', import.meta.url))));

const port = Number(process.env['PORT'] ?? 3001);
try {
    reportInitialization(await initializeUsers(pool));
    await asegurarMateriaLibre(pool);
    await completarModalidades(pool);
    const server = app.listen(port, () => {
        const address = server.address();
        if (address && typeof address !== 'string') console.log(`SSOT2026 escuchando en http://localhost:${address.port}`);
    });
} catch {
    console.error('No se pudo inicializar la app. Verificá las migraciones y AUTH_ADMIN_USERNAME/AUTH_ADMIN_PASSWORD para el primer arranque.');
    process.exitCode = 1;
    await pool.end();
}
