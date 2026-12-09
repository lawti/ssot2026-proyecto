import {ApiRequestError, changePassword, clearSession, eliminarCuenta, generateRecoveryCodes, isAuthenticated, login, logout, recover, register, registroCampos, restoreSession} from './api.js';
import type {AuthenticatedUser, RegistroCampos} from '../backend/browser-contract.js';
import {confirmAction} from './confirm.js';
import {createRegistroForm, type RegistroForm} from './registro-form.js';

export function initializeAuthentication(onSession: (user: AuthenticatedUser | undefined) => void): void {
    const panel = document.querySelector<HTMLElement>('#authentication')!;
    const identityForm = document.querySelector<HTMLFormElement>('#identity-form')!;
    const username = document.querySelector<HTMLInputElement>('#login-user')!;
    const loginUsername = document.querySelector<HTMLInputElement>('#login-username')!;
    const password = document.querySelector<HTMLInputElement>('#login-password')!;
    const loginForm = document.querySelector<HTMLFormElement>('#login-form')!;
    const recoveryForm = document.querySelector<HTMLFormElement>('#recovery-form')!;
    const session = document.querySelector<HTMLElement>('#session')!;
    const error = document.querySelector<HTMLElement>('#auth-status')!;
    const codesDialog = document.querySelector<HTMLDialogElement>('#recovery-codes')!;
    const account = document.querySelector<HTMLDialogElement>('#account')!;
    const accountForm = document.querySelector<HTMLFormElement>('#account-form')!;
    const accountManagement = document.querySelector<HTMLElement>('#account-management');
    const accountTitle = document.querySelector<HTMLElement>('#account-dialog-title');
    const closeAccountDialog = document.querySelector<HTMLButtonElement>('#close-account-dialog');
    const deleteAccountDialog = document.querySelector<HTMLDialogElement>('#delete-account-dialog')!;
    const deleteAccountForm = document.querySelector<HTMLFormElement>('#delete-account-form')!;
    const deleteAccountConfirmation = document.querySelector<HTMLInputElement>('#delete-account-confirmation')!;
    const deleteAccountPassword = document.querySelector<HTMLInputElement>('#delete-account-password')!;
    const deleteAccountButton = document.querySelector<HTMLButtonElement>('#confirm-delete-account')!;
    const deleteAccountStatus = document.querySelector<HTMLElement>('#delete-account-status')!;
    const requiredDeletionConfirmation = 'Deseo eliminar mi cuenta y entiendo que esta acción es irreversible';

    const registroForm = document.querySelector<HTMLFormElement>('#registro-form')!;
    let campos: RegistroCampos | undefined;
    let registro: RegistroForm | undefined;

    function showStep(step: 'identity' | 'password' | 'recovery' | 'registro'): void {
        identityForm.hidden = step !== 'identity';
        loginForm.hidden = step !== 'password';
        recoveryForm.hidden = step !== 'recovery';
        registroForm.hidden = step !== 'registro';
        password.value = '';
        error.textContent = '';
        document.querySelector('#authentication-title')!.textContent =
            step === 'recovery' ? 'Recuperar contraseña' : step === 'registro' ? 'Crear cuenta' : 'Iniciar sesión';
        const focus = step === 'identity' ? username : step === 'password' ? password : step === 'recovery'
            ? document.querySelector<HTMLInputElement>('#recover-user')! : registroForm.querySelector<HTMLInputElement>('input');
        focus?.focus();
    }

    function signedOut(): void {
        clearSession();
        panel.hidden = false;
        if (accountManagement) accountManagement.hidden = true;
        session.hidden = true;
        account.close();
        identityForm.reset();
        loginForm.reset();
        recoveryForm.reset();
        onSession(undefined);
        showStep('identity');
    }

    function signedIn(user: AuthenticatedUser): void {
        loginForm.reset();
        panel.hidden = true;
        session.hidden = false;
        document.querySelector('#session-user')!.textContent = user.usuario;
        account.close();
        onSession(user);
    }

    async function action(form: HTMLFormElement, work: () => Promise<void>): Promise<void> {
        // solo se reactiva lo que estaba activo: un campo marcado "Ninguna" sigue deshabilitado
        const inputs = [...form.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLButtonElement>('input, select, button')]
            .filter(input => !input.disabled);
        inputs.forEach(input => { input.disabled = true; });
        error.textContent = '';
        try { await work(); }
        catch (failure) { error.textContent = failure instanceof Error ? failure.message : 'No se pudo completar la operación.'; }
        finally {
            form.querySelectorAll<HTMLInputElement>('input[type=password]').forEach(input => { input.value = ''; });
            inputs.forEach(input => { input.disabled = false; });
            if (form === loginForm && !panel.hidden && !form.hidden) password.focus();
        }
    }

    function savedCodes(codes: string[]): Promise<void> {
        document.querySelector('#codes')!.textContent = codes.join('\n');
        codesDialog.oncancel = event => event.preventDefault();
        const download = document.querySelector<HTMLButtonElement>('#download-codes')!;
        download.onclick = () => {
            const url = URL.createObjectURL(new Blob(['SSOT2026 · Códigos de recuperación\n\n' + codes.join('\n')], {type: 'text/plain'}));
            const link = document.createElement('a');
            link.href = url;
            link.download = 'ssot2026-codigos.txt';
            link.click();
            URL.revokeObjectURL(url);
        };
        codesDialog.showModal();
        return new Promise(resolve => {
            const saved = document.querySelector<HTMLButtonElement>('#saved-codes')!;
            saved.onclick = () => {
                codesDialog.close();
                document.querySelector('#codes')!.textContent = '';
                download.onclick = null;
                saved.onclick = null;
                resolve();
            };
        });
    }

    if (closeAccountDialog) closeAccountDialog.onclick = () => account.close();

    identityForm.onsubmit = event => {
        event.preventDefault();
        loginUsername.value = username.value;
        document.querySelector('#login-identity')!.textContent = username.value;
        showStep('password');
    };
    document.querySelector<HTMLButtonElement>('#change-identity')!.onclick = () => showStep('identity');

    loginForm.onsubmit = event => {
        event.preventDefault();
        const data = new FormData(loginForm);
        void action(loginForm, async () => {
            const result = await login(String(data.get('usuario')), String(data.get('contrasena')));
            signedIn(result.user);
        });
    };

    document.querySelector<HTMLButtonElement>('#show-registro')!.onclick = () => {
        void action(identityForm, async () => {
            // los campos se piden una vez (salen del SSOT); el formulario se arma de nuevo en cada visita
            campos ??= await registroCampos();
            registro = createRegistroForm(campos, registroForm);
            showStep('registro');
        });
    };
    document.querySelector<HTMLButtonElement>('#registro-volver')!.onclick = () => showStep('identity');

    registroForm.onsubmit = event => {
        event.preventDefault();
        const form = registro!;
        if (!form.valid()) return;
        void action(registroForm, async () => {
            form.problems([]);
            try {
                const result = await register(form.read());
                await savedCodes(result.codes);
                signedIn(result.user);
            } catch (failure) {
                if (failure instanceof ApiRequestError && form.problems(failure.problems)) throw new Error('Revisá los campos marcados.');
                throw failure;
            }
        });
    };

    document.querySelector<HTMLButtonElement>('#show-recovery')!.onclick = () => {
        document.querySelector<HTMLInputElement>('#recover-user')!.value = username.value;
        showStep('recovery');
    };

    document.querySelector<HTMLButtonElement>('#show-login')!.onclick = () => {
        recoveryForm.reset();
        showStep('password');
    };

    recoveryForm.onsubmit = event => {
        event.preventDefault();
        const data = new FormData(recoveryForm);
        void action(recoveryForm, async () => {
            const result = await recover(String(data.get('usuario')), String(data.get('codigo')), String(data.get('contrasena')));
            recoveryForm.reset();
            await savedCodes(result.codes);
            showStep('identity');
            error.textContent = 'Contraseña recuperada. Iniciá sesión con la nueva contraseña.';
        });
    };

    document.querySelector<HTMLButtonElement>('#logout')!.onclick = async () => {
        const ok = await confirmAction({
            title: 'Cerrar sesión',
            message: '¿Estás seguro de que deseas cerrar tu sesión actual?',
            confirmText: 'Cerrar sesión',
            danger: true,
        });
        if (!ok) return;
        void logout().catch(() => {}).finally(() => {
            signedOut();
        });
    };

    document.querySelector<HTMLButtonElement>('#manage-account')!.onclick = () => {
        accountForm.reset();
        document.querySelector('#account-status')!.textContent = '';
        panel.hidden = true;
        if (accountManagement) accountManagement.hidden = false;
        const user = document.querySelector('#session-user')?.textContent;
        if (accountTitle) accountTitle.textContent = user ? `Mi cuenta · ${user}` : 'Mi cuenta';
        account.showModal();
    };

    document.querySelector<HTMLButtonElement>('#close-account')!.onclick = () => account.close();

    document.querySelector<HTMLButtonElement>('#open-delete-account')!.onclick = () => {
        deleteAccountForm.reset();
        deleteAccountButton.disabled = true;
        deleteAccountStatus.textContent = '';
        deleteAccountDialog.showModal();
        deleteAccountConfirmation.focus();
    };
    document.querySelector<HTMLButtonElement>('#cancel-delete-account')!.onclick = () => deleteAccountDialog.close();
    deleteAccountDialog.addEventListener('close', () => {
        deleteAccountForm.reset();
        deleteAccountButton.disabled = true;
        deleteAccountStatus.textContent = '';
    });
    deleteAccountConfirmation.addEventListener('input', () => {
        deleteAccountButton.disabled = deleteAccountConfirmation.value !== requiredDeletionConfirmation;
    });
    deleteAccountForm.onsubmit = event => {
        event.preventDefault();
        if (deleteAccountConfirmation.value !== requiredDeletionConfirmation) return;
        const confirmation = deleteAccountConfirmation.value;
        const currentPassword = deleteAccountPassword.value;
        deleteAccountButton.disabled = true;
        deleteAccountStatus.textContent = '';
        void eliminarCuenta(confirmation, currentPassword).then(() => {
            deleteAccountDialog.close();
            account.close();
            signedOut();
        }).catch(failure => {
            deleteAccountPassword.value = '';
            deleteAccountStatus.textContent = failure instanceof Error ? failure.message : 'No se pudo eliminar la cuenta.';
            deleteAccountButton.disabled = deleteAccountConfirmation.value !== requiredDeletionConfirmation;
        });
    };

    accountForm.onsubmit = event => {
        event.preventDefault();
        const data = new FormData(accountForm);
        const password = String(data.get('actual'));
        const next = String(data.get('nueva'));
        void action(accountForm, async () => {
            try {
                const result = next ? await changePassword(password, next) : await generateRecoveryCodes(password);
                account.close();
                await savedCodes(result.codes);
                if (next) {
                    signedOut();
                }
            } catch (failure) {
                document.querySelector('#account-status')!.textContent = failure instanceof Error ? failure.message : 'No se pudo completar la operación.';
            }
        });
    };

    window.addEventListener('sessionexpired', () => {
        signedOut();
    });

    if (!isAuthenticated()) signedOut();
    else {
        panel.hidden = true;
        const status = document.querySelector<HTMLElement>('#status')!;
        status.textContent = 'Restaurando sesión…';
        void restoreSession().then(user => {
            if (user) signedIn(user);
            else signedOut();
        }).catch(() => {
            panel.hidden = false;
            showStep('identity');
            error.textContent = 'No se pudo recuperar la sesión. Volvé a cargar la página para reintentar.';
        }).finally(() => {
            if (status.textContent === 'Restaurando sesión…') status.textContent = '';
        });
    }
}
