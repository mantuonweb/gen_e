import { HttpHeaders } from '@angular/common/http';
import { Injectable } from '@angular/core';
import Keycloak from 'keycloak-js';

@Injectable({ providedIn: 'root' })
export class AuthService {
  private readonly keycloak = new Keycloak({
    url: 'http://localhost:8080',
    realm: 'semantic-search',
    clientId: 'semantic-search-api',
  });
  private readonly initialized = this.keycloak.init({ onLoad: 'login-required', pkceMethod: 'S256' });

  async ready(): Promise<void> { await this.initialized; }

  get username(): string { return this.keycloak.tokenParsed?.['preferred_username']?.toString() ?? 'Signed in'; }

  async authorizationHeaders(): Promise<HttpHeaders> {
    await this.ready();
    await this.keycloak.updateToken(30);
    if (!this.keycloak.token) throw new Error('No access token available; sign in again.');
    return new HttpHeaders({ Authorization: `Bearer ${this.keycloak.token}` });
  }

  async logout(): Promise<void> {
    await this.keycloak.logout({ redirectUri: window.location.origin });
  }
}
