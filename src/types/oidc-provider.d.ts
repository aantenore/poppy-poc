// oidc-provider ships without type declarations; the login server uses it through these loose types.
declare module "oidc-provider" {
    export type KoaContextWithOIDC = any;
    export type Configuration = Record<string, any>;
    export const errors: Record<string, new (...args: any[]) => Error>;
    export default class Provider {
        constructor(issuer: string, configuration: Configuration);
        proxy: boolean;
        issuer: string;
        callback(): (req: import("node:http").IncomingMessage, res: import("node:http").ServerResponse) => void;
        on(event: string, listener: (...args: any[]) => void): this;
        interactionDetails(req: any, res: any): Promise<any>;
        interactionResult(req: any, res: any, result: any, options?: any): Promise<string>;
        interactionFinished(req: any, res: any, result: any, options?: any): Promise<void>;
        Grant: any;
        Client: any;
        AccessToken: any;
        RefreshToken: any;
        [key: string]: any;
    }
}
