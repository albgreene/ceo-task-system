/**
 * Shared Google OAuth2 client for Calendar + Sheets
 */

import { google } from 'googleapis';
import { loadConfig } from '../shared/config.js';
import { createLogger } from '../shared/logger.js';
import { getStorage } from '../memory/simple-storage.js';
import type { GoogleTokens } from '../shared/types.js';

const logger = createLogger({ module: 'google-auth' });

const SCOPES = [
  'https://www.googleapis.com/auth/calendar',
  'https://www.googleapis.com/auth/spreadsheets',
  'https://www.googleapis.com/auth/gmail.readonly',
  'https://www.googleapis.com/auth/gmail.modify',
];

export function createOAuth2Client() {
  const config = loadConfig();
  return new google.auth.OAuth2(
    config.GOOGLE_CLIENT_ID,
    config.GOOGLE_CLIENT_SECRET,
    config.GOOGLE_REDIRECT_URI,
  );
}

export function getAuthUrl(): string {
  const client = createOAuth2Client();
  return client.generateAuthUrl({
    access_type: 'offline',
    scope: SCOPES,
    prompt: 'consent',
  });
}

export async function handleAuthCallback(code: string): Promise<GoogleTokens> {
  const client = createOAuth2Client();
  const { tokens } = await client.getToken(code);

  const googleTokens: GoogleTokens = {
    access_token: tokens.access_token ?? '',
    refresh_token: tokens.refresh_token ?? '',
    expiry_date: tokens.expiry_date ?? 0,
  };

  const storage = getStorage();
  await storage.saveGoogleTokens(googleTokens);
  logger.info('Google OAuth tokens stored');

  return googleTokens;
}

export async function getAuthedClient() {
  const config = loadConfig();
  const client = createOAuth2Client();
  const storage = getStorage();

  // Try DB tokens first
  let tokens = await storage.getGoogleTokens();

  // Fall back to refresh token from env
  if (!tokens && config.GOOGLE_REFRESH_TOKEN) {
    tokens = {
      access_token: '',
      refresh_token: config.GOOGLE_REFRESH_TOKEN,
      expiry_date: 0,
    };
  }

  if (!tokens || !tokens.refresh_token) {
    throw new Error('No Google tokens available. Visit /oauth/authorize to authenticate.');
  }

  client.setCredentials({
    access_token: tokens.access_token,
    refresh_token: tokens.refresh_token,
    expiry_date: tokens.expiry_date,
  });

  // Auto-refresh if expired
  if (tokens.expiry_date && tokens.expiry_date < Date.now()) {
    logger.info('Google token expired, refreshing');
    const { credentials } = await client.refreshAccessToken();
    const refreshed: GoogleTokens = {
      access_token: credentials.access_token ?? '',
      refresh_token: credentials.refresh_token ?? tokens.refresh_token,
      expiry_date: credentials.expiry_date ?? 0,
    };
    await storage.saveGoogleTokens(refreshed);
    client.setCredentials(credentials);
  }

  return client;
}
