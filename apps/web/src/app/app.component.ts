import { CommonModule } from '@angular/common';
import { HttpClient, HttpParams } from '@angular/common/http';
import { Component, NgZone, OnInit } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { firstValueFrom } from 'rxjs';
import { AuthService } from './auth.service';

type SearchResult = {
  id: string;
  content: string;
  metadata: Record<string, unknown>;
  score: number;
  rrf: { vectorRank: number; lexicalRank: number; vectorContribution: number; lexicalContribution: number; score: number };
};
type Evaluation = { pAt5: number; pAt10: number; rAt5: number; rAt10: number; mrr: number; relevantCount: number; evaluatedCount: number };
type ExistingDocument = { id: string; content?: string; metadata: Record<string, unknown>; createdAt: string; chunkCount: number };

@Component({
  selector: 'app-root',
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './app.component.html',
  styleUrl: './app.component.css',
})
export class AppComponent implements OnInit {
  activeScreen: 'search' | 'documents' | 'add' | 'update' = 'search';
  documentInputMode: 'text' | 'pdf' = 'text';
  query = '';
  metadataText = '';
  relevantIdsText = '';
  documentText = '';
  documentMetadataText = '{\n  "source": "manual"\n}';
  selectedPdfName = '';
  pdfLoading = false;
  existingDocuments: ExistingDocument[] = [];
  selectedDocumentId = '';
  documentsLoading = false;
  results: SearchResult[] = [];
  searched = false;
  evaluation: Evaluation | null = null;
  loading = false;
  ingesting = false;
  cached = false;
  error = '';
  notice = '';
  username = 'Signing in…';

  constructor(private readonly http: HttpClient, private readonly auth: AuthService, private readonly ngZone: NgZone) {}

  async ngOnInit(): Promise<void> {
    try { await this.auth.ready(); this.username = this.auth.username; }
    catch { this.error = 'Could not complete sign-in with Keycloak.'; }
  }

  async logout(): Promise<void> { await this.auth.logout(); }

  openAddScreen(): void {
    this.activeScreen = 'add';
    this.startNewDocument();
  }

  async openUpdateScreen(): Promise<void> {
    this.activeScreen = 'update';
    this.startNewDocument();
    await this.refreshDocuments();
  }

  async openDocumentsScreen(): Promise<void> {
    this.activeScreen = 'documents';
    this.error = '';
    await this.refreshDocuments();
  }

  async refreshDocuments(): Promise<void> {
    this.ngZone.run(() => {
      this.documentsLoading = true;
      this.error = '';
    });
    try {
      const headers = await this.auth.authorizationHeaders();
      const response = await firstValueFrom(this.http.get<{ documents: ExistingDocument[] }>('/api/documents', { headers }));
      this.ngZone.run(() => { this.existingDocuments = response.documents ?? []; });
    } catch (err) {
      this.ngZone.run(() => { this.error = this.describeError(err); });
    } finally {
      this.ngZone.run(() => { this.documentsLoading = false; });
    }
  }

  async selectExistingDocument(): Promise<void> {
    if (!this.selectedDocumentId) return;
    this.error = '';
    try {
      const headers = await this.auth.authorizationHeaders();
      const document = await firstValueFrom(this.http.get<ExistingDocument>(`/api/documents/${encodeURIComponent(this.selectedDocumentId)}`, { headers }));
      this.documentText = document.content ?? '';
      this.documentMetadataText = JSON.stringify(document.metadata ?? {}, null, 2);
      this.documentInputMode = 'text';
      this.selectedPdfName = '';
      this.notice = `Editing document ${document.id}`;
    } catch (err) {
      this.error = this.describeError(err);
    }
  }

  startNewDocument(): void {
    this.selectedDocumentId = '';
    this.documentText = '';
    this.documentMetadataText = '{\n  "source": "manual"\n}';
    this.selectedPdfName = '';
    this.documentInputMode = 'text';
    this.error = '';
    this.notice = '';
  }

  async search(): Promise<void> {
    this.error = '';
    this.notice = '';
    this.evaluation = null;
    if (!this.query.trim()) { this.error = 'Enter a search query first.'; return; }
    let metadata: Record<string, unknown> | undefined;
    if (this.metadataText.trim()) {
      try { metadata = JSON.parse(this.metadataText); }
      catch { this.error = 'Metadata filter must be valid JSON.'; return; }
    }
    const relevantIds = this.relevantIdsText.split(/[\s,]+/).map((id) => id.trim()).filter(Boolean);
    let params = new HttpParams().set('q', this.query.trim());
    if (metadata) params = params.set('metadata', JSON.stringify(metadata));
    if (relevantIds.length) params = params.set('relevantIds', relevantIds.join(','));
    this.loading = true;
    try {
      const headers = await this.auth.authorizationHeaders();
      const response = await firstValueFrom(this.http.get<{ results: SearchResult[]; evaluation: Evaluation | null; cached: boolean }>('/api/search', { params, headers }));
      this.ngZone.run(() => {
        this.results = response.results ?? [];
        this.searched = true;
        this.evaluation = response.evaluation ?? null;
        this.cached = response.cached ?? false;
      });
    } catch (err) {
      this.ngZone.run(() => { this.error = this.describeError(err); });
    } finally {
      this.ngZone.run(() => { this.loading = false; });
    }
  }

  async selectPdf(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;
    this.error = '';
    this.notice = '';
    this.documentText = '';
    this.selectedPdfName = '';
    if (file.type !== 'application/pdf' && !file.name.toLowerCase().endsWith('.pdf')) {
      this.error = 'Choose a PDF file.';
      input.value = '';
      return;
    }
    if (file.size > 20 * 1024 * 1024) {
      this.error = 'PDFs must be 20 MB or smaller.';
      input.value = '';
      return;
    }
    this.pdfLoading = true;
    try {
      const pdfjs = await import('pdfjs-dist');
      pdfjs.GlobalWorkerOptions.workerSrc = new URL('pdfjs-dist/build/pdf.worker.min.mjs', import.meta.url).toString();
      const pdf = await pdfjs.getDocument({ data: await file.arrayBuffer() }).promise;
      const pages: string[] = [];
      for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
        const page = await pdf.getPage(pageNumber);
        const text = await page.getTextContent();
        pages.push(text.items.map((item) => ('str' in item ? item.str : '')).join(' ').trim());
      }
      this.documentText = pages.filter(Boolean).join('\n\n');
      this.selectedPdfName = file.name;
      this.documentMetadataText = JSON.stringify({ source: file.name, type: 'pdf' }, null, 2);
      if (!this.documentText) this.error = 'No selectable text was found in this PDF. Scanned PDFs need OCR before they can be indexed.';
    } catch {
      this.error = 'Could not read this PDF. Check that it is a valid, unencrypted PDF.';
      input.value = '';
    } finally {
      this.pdfLoading = false;
    }
  }

  async ingest(): Promise<void> {
    this.error = '';
    this.notice = '';
    if (this.activeScreen === 'update' && !this.selectedDocumentId) { this.error = 'Select a document to update first.'; return; }
    if (!this.documentText.trim()) { this.error = 'Add some document text before indexing.'; return; }
    let metadata: Record<string, unknown> = {};
    try { metadata = this.documentMetadataText.trim() ? JSON.parse(this.documentMetadataText) : {}; }
    catch { this.error = 'Document metadata must be valid JSON.'; return; }
    this.ingesting = true;
    try {
      const headers = await this.auth.authorizationHeaders();
      const payload = { content: this.documentText.trim(), metadata };
      const isUpdate = this.activeScreen === 'update';
      const response = isUpdate
        ? await firstValueFrom(this.http.put<{ id: string }>(`/api/documents/${encodeURIComponent(this.selectedDocumentId)}`, payload, { headers }))
        : await firstValueFrom(this.http.post<{ id: string }>('/api/documents', payload, { headers }));
      this.notice = `${isUpdate ? 'Updated' : 'Indexed'} document ${response.id}`;
      this.documentText = '';
      this.selectedPdfName = '';
      this.selectedDocumentId = '';
      await this.refreshDocuments();
    } catch (err) {
      this.error = this.describeError(err);
    } finally { this.ingesting = false; }
  }

  formatMetric(value: number): string { return `${(value * 100).toFixed(1)}%`; }
  formatScore(value: number): string { return Number(value).toFixed(5); }
  formatMetadataValue(value: unknown): string {
    return typeof value === 'string' ? value : JSON.stringify(value) ?? '';
  }
  private describeError(error: unknown): string {
    if (typeof error === 'object' && error !== null && 'error' in error) {
      const detail = (error as { error?: { message?: string } | string }).error;
      if (typeof detail === 'string') return detail;
      if (detail?.message) return detail.message;
    }
    return 'The request failed. Check that the Docker Compose services are running.';
  }
}
