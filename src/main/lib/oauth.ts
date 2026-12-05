import { createHash, randomBytes } from 'crypto';
import { URL } from 'url';

export interface OAuthMetadata {
  authorization_endpoint: string;
  token_endpoint: string;
  registration_endpoint?: string;
}

/**
 * Fetch OAuth metadata from server's well-known endpoint
 * Returns null if server doesn't support OAuth
 */
export async function fetchOAuthMetadata(mcpBaseUrl: string): Promise<OAuthMetadata | null> {
  try {
    const origin = new URL(mcpBaseUrl).origin;
    const metadataUrl = `${origin}/.well-known/oauth-authorization-server`;
    const response = await fetch(metadataUrl);
    if (response.ok) {
      return await response.json() as OAuthMetadata;
    }
    return null;
  } catch {
    return null;
  }
}

export interface OAuthConfig {
  mcpBaseUrl: string; // e.g., http://localhost:3000/v1/links/abc123
  redirectUri?: string; // Optional custom redirect URI for deeplinks
}

export interface OAuthTokens {
  accessToken: string;
  refreshToken?: string;
  expiresAt?: number;
  tokenType: string;
}

export interface OAuthCallbacks {
  onStatus: (message: string) => void;
  onError: (error: string) => void;
}

const CALLBACK_PORT = 8914;
const CALLBACK_PATH = '/callback';
// Client names for OAuth registration
// Some MCP servers (like Figma) have an allowlist - try 'gora' first, fall back to 'Codex'
const CLIENT_NAME = 'gora';
const FALLBACK_CLIENT_NAME = 'Codex';

// Generate PKCE code verifier and challenge
export function generatePKCE(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

// Generate random state for CSRF protection
export function generateState(): string {
  return randomBytes(16).toString('hex');
}

export class CraftOAuth {
  private config: OAuthConfig;
  private callbacks: OAuthCallbacks;

  constructor(config: OAuthConfig, callbacks: OAuthCallbacks) {
    this.config = config;
    this.callbacks = callbacks;
  }

  // Get OAuth server metadata
  private async getServerMetadata(): Promise<{
    authorization_endpoint: string;
    token_endpoint: string;
    registration_endpoint?: string;
  }> {
    const metadataUrl = `${this.config.mcpBaseUrl}/.well-known/oauth-authorization-server`;

    const response = await fetch(metadataUrl);
    if (!response.ok) {
      throw new Error(`Failed to get OAuth metadata: ${response.status}`);
    }

    return response.json() as Promise<{
      authorization_endpoint: string;
      token_endpoint: string;
      registration_endpoint?: string;
    }>;
  }

  // Register OAuth client dynamically
  private async registerClient(registrationEndpoint: string, clientName: string): Promise<{
    client_id: string;
    client_secret?: string;
  }> {
    const redirectUri = this.config.redirectUri || `http://localhost:${CALLBACK_PORT}${CALLBACK_PATH}`;

    const response = await fetch(registrationEndpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        client_name: clientName,
        redirect_uris: [redirectUri],
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: 'none', // Public client
      }),
    });

    if (!response.ok) {
      const error = await response.text();
      throw new Error(`Failed to register OAuth client: ${error}`);
    }

    return response.json() as Promise<{
      client_id: string;
      client_secret?: string;
    }>;
  }

  // Exchange authorization code for tokens
  private async exchangeCodeForTokens(
    tokenEndpoint: string,
    code: string,
    codeVerifier: string,
    clientId: string,
    redirectUri?: string,
    clientSecret?: string
  ): Promise<OAuthTokens> {
    const uri = redirectUri || this.config.redirectUri || `http://localhost:${CALLBACK_PORT}${CALLBACK_PATH}`;

    const params = new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: uri,
      client_id: clientId,
      code_verifier: codeVerifier,
    });

    // Add client_secret if provided (some servers require it)
    if (clientSecret) {
      params.set('client_secret', clientSecret);
    }

    const response = await fetch(tokenEndpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: params.toString(),
    });

    if (!response.ok) {
      const error = await response.text();
      throw new Error(`Failed to exchange code for tokens: ${error}`);
    }

    const data = await response.json() as {
      access_token: string;
      refresh_token?: string;
      expires_in?: number;
      token_type?: string;
    };

    return {
      accessToken: data.access_token,
      refreshToken: data.refresh_token,
      expiresAt: data.expires_in ? Date.now() + data.expires_in * 1000 : undefined,
      tokenType: data.token_type || 'Bearer',
    };
  }

  // Refresh access token
  async refreshAccessToken(
    refreshToken: string,
    clientId: string
  ): Promise<OAuthTokens> {
    const metadata = await this.getServerMetadata();

    const params = new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
      client_id: clientId,
    });

    const response = await fetch(metadata.token_endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: params.toString(),
    });

    if (!response.ok) {
      throw new Error('Failed to refresh token');
    }

    const data = await response.json() as {
      access_token: string;
      refresh_token?: string;
      expires_in?: number;
      token_type?: string;
    };

    return {
      accessToken: data.access_token,
      refreshToken: data.refresh_token || refreshToken,
      expiresAt: data.expires_in ? Date.now() + data.expires_in * 1000 : undefined,
      tokenType: data.token_type || 'Bearer',
    };
  }

  /**
   * Start OAuth flow without waiting for callback (for deeplink-based flows)
   * Returns the authorization URL and state/verifier for later token exchange
   * @param preloadedMetadata - Optional pre-fetched OAuth metadata to avoid duplicate fetch
   */
  async startAuthFlow(preloadedMetadata?: OAuthMetadata): Promise<{
    authUrl: string;
    state: string;
    codeVerifier: string;
    tokenEndpoint: string;
    clientId: string;
    clientSecret?: string;
  }> {
    this.callbacks.onStatus('Fetching OAuth server configuration...');
    const metadata = preloadedMetadata || await this.getServerMetadata();

    // Register client if endpoint available
    let clientId: string;
    let clientSecret: string | undefined;
    if (metadata.registration_endpoint) {
      // Try primary client name first, fall back to alternative if rejected
      this.callbacks.onStatus(`Registering client as '${CLIENT_NAME}'...`);
      try {
        const client = await this.registerClient(metadata.registration_endpoint, CLIENT_NAME);
        clientId = client.client_id;
        clientSecret = client.client_secret;
        this.callbacks.onStatus(`Registered as client: ${clientId}`);
      } catch (error) {
        // Try fallback client name (some servers have allowlists)
        this.callbacks.onStatus(`Registration as '${CLIENT_NAME}' failed, trying '${FALLBACK_CLIENT_NAME}'...`);
        const client = await this.registerClient(metadata.registration_endpoint, FALLBACK_CLIENT_NAME);
        clientId = client.client_id;
        clientSecret = client.client_secret;
        this.callbacks.onStatus(`Registered as client: ${clientId}`);
      }
    } else {
      // No registration endpoint - use default client ID
      clientId = 'gora';
    }

    const pkce = generatePKCE();
    const state = generateState();
    const redirectUri = this.config.redirectUri || `http://localhost:${CALLBACK_PORT}${CALLBACK_PATH}`;

    const authUrl = new URL(metadata.authorization_endpoint);
    authUrl.searchParams.set('response_type', 'code');
    authUrl.searchParams.set('client_id', clientId);
    authUrl.searchParams.set('redirect_uri', redirectUri);
    authUrl.searchParams.set('state', state);
    authUrl.searchParams.set('code_challenge', pkce.challenge);
    authUrl.searchParams.set('code_challenge_method', 'S256');

    return {
      authUrl: authUrl.toString(),
      state,
      codeVerifier: pkce.verifier,
      tokenEndpoint: metadata.token_endpoint,
      clientId,
      clientSecret,
    };
  }

  /**
   * Complete OAuth flow by exchanging code for tokens (called after deeplink callback)
   */
  async completeAuthFlow(
    code: string,
    codeVerifier: string,
    tokenEndpoint: string,
    clientId: string,
    clientSecret?: string
  ): Promise<OAuthTokens> {
    const redirectUri = this.config.redirectUri || `http://localhost:${CALLBACK_PORT}${CALLBACK_PATH}`;
    return this.exchangeCodeForTokens(tokenEndpoint, code, codeVerifier, clientId, redirectUri, clientSecret);
  }
}

// Helper to extract the base MCP URL from a full MCP URL
export function getMcpBaseUrl(mcpUrl: string): string {
  // Remove /mcp or /sse suffix if present
  return mcpUrl.replace(/\/(mcp|sse)\/?$/, '');
}
