// Where the end to end suite finds the offline demo. Two demos run: the main one, which every spec shares, and a second one for the
// specs that lock the sign in out, so a lockout never reaches another spec. The ports can be moved with the variables below.
const port = (name: string, fallback: number) => Number(process.env[name] ?? fallback);

export const APP_PORT = port('E2E_APP_PORT', 3100);
export const MOCK_PORT = port('E2E_MOCK_PORT', 4110);
export const AUTH_APP_PORT = port('E2E_AUTH_APP_PORT', 3200);
export const AUTH_MOCK_PORT = port('E2E_AUTH_MOCK_PORT', 4210);

export const APP_URL = `http://127.0.0.1:${APP_PORT}`;
export const MOCK_URL = `http://127.0.0.1:${MOCK_PORT}`;
export const AUTH_APP_URL = `http://127.0.0.1:${AUTH_APP_PORT}`;
export const AUTH_MOCK_URL = `http://127.0.0.1:${AUTH_MOCK_PORT}`;

// The sample password of the offline demo, which the demo prints. It protects nothing.
export const OPERATOR_PASSWORD = 'operator-demo-passphrase';

export const STORAGE_STATE = 'e2e/.auth/operator.json';
