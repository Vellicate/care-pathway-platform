import { createHash, randomUUID } from 'node:crypto';
import type { ImportStore, ObjectStore } from './ports.js';
import type { ImportDecision, ImportJob, NewDecision, NewImportJob } from './types.js';

export class InMemoryObjectStore implements ObjectStore {
  private objects = new Map<string, Buffer>();
  async put(tenantId: string, bytes: Buffer) {
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    if (!this.objects.has(`${tenantId}|${sha256}`)) this.objects.set(`${tenantId}|${sha256}`, Buffer.from(bytes));
    return { sha256, sizeBytes: bytes.length };
  }
  async get(tenantId: string, sha256: string) { return this.objects.get(`${tenantId}|${sha256}`) ?? null; }
}

export class InMemoryImportStore implements ImportStore {
  private jobs = new Map<string, ImportJob>();
  private decs: (ImportDecision & { tenantId: string })[] = [];
  private seq = 0;
  constructor(private readonly now: () => Date = () => new Date()) {}
  async findExisting(tenantId: string, sha256: string, importerVersion: string, limitsProfile: string) {
    return [...this.jobs.values()].find((j) => j.tenantId === tenantId && j.sha256 === sha256 && j.importerVersion === importerVersion && j.limitsProfile === limitsProfile) ?? null;
  }
  async create(tenantId: string, job: NewImportJob) {
    const rec: ImportJob = { ...job, id: randomUUID(), tenantId, createdAt: this.now().toISOString() };
    this.jobs.set(rec.id, rec);
    return rec;
  }
  async get(tenantId: string, id: string) { const j = this.jobs.get(id); return j && j.tenantId === tenantId ? j : null; }
  async list(tenantId: string, limit: number) { return [...this.jobs.values()].filter((j) => j.tenantId === tenantId).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, limit); }
  async addDecision(tenantId: string, d: NewDecision) {
    if (!(await this.get(tenantId, d.importId))) throw new Error('unknown import');
    const rec = { ...d, seq: ++this.seq, id: randomUUID(), decidedAt: this.now().toISOString(), tenantId };
    this.decs.push(rec);
    const { tenantId: _t, ...out } = rec;
    return out;
  }
  async decisions(tenantId: string, importId: string) {
    return this.decs.filter((d) => d.tenantId === tenantId && d.importId === importId).map(({ tenantId: _t, ...d }) => d).sort((a, b) => a.seq - b.seq);
  }
}
