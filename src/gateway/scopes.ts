// Scope enforcement at the gateway (section 7). Services check again (zero trust).
import { accountRequired, insufficientScope } from "./app.ts";
import type { PoppyContext } from "./app.ts";

// Signed out: 401 challenge with the scopes and no error code. Signed in without them: 403.
export function requireScopes(poppy: PoppyContext, scopes: string[], extra: Record<string, string> = {}): void {
    if (!poppy.token) throw accountRequired(scopes, extra);
    const missing = scopes.filter((s) => !poppy.token!.scopes.includes(s));
    if (missing.length) throw insufficientScope(scopes, extra);
}
