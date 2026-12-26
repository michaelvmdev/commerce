import {
  DeleteFile,
  GetFileContent,
  InMemoryFileRepository,
  InMemoryFileStorage,
  UploadFile,
  type StoredFileProps,
} from '@commerce/files';
import { FixedClock, UuidV7Generator } from '@commerce/kernel';
import { type AuthenticatedStaff } from '../../../shared/application/auth';
import {
  ATTACHMENT_OWNER_TYPES,
  canWrite,
  FISCAL_RETENTION_YEARS,
  isAttachmentOwnerType,
  ORPHAN_RULE,
  ownerRuleOf,
  retentionUntil,
  supplierInvoiceFileKind,
  type AttachmentOwnerType,
} from '../domain/attachment-owners';
import {
  type AttachmentDirectory,
  type AttachmentView,
  AttachFileCommand,
  AttachFileHandler,
  DeleteAttachmentCommand,
  DeleteAttachmentHandler,
  GetAttachmentContentHandler,
  GetAttachmentContentQuery,
  GetAttachmentHandler,
  GetAttachmentQuery,
  ListAttachmentsHandler,
  ListAttachmentsQuery,
  MAX_ATTACHMENTS_PER_OWNER,
} from './attachments';

const OWNER = '0193a1b2-c3d4-7e5f-8a6b-000000000001';
const now = new Date('2027-01-04T15:00:00Z');

function staff(permissions: string[], userId = '0193a1b2-c3d4-7e5f-8a6b-0000000000aa'): AuthenticatedStaff {
  return { userId, email: 'ana@empresa.pe', name: 'Ana', amr: ['pwd'], pending: [], permissions };
}

class FakeDirectory implements AttachmentDirectory {
  readonly owners = new Set<string>([
    `supplier:${OWNER}`,
    `supplier_invoice:${OWNER}`,
    `import_job:${OWNER}`,
  ]);
  readonly links: { type: string; ownerId: string; fileId: string }[] = [];
  readonly deletions: { fileId: string; actorId: string }[] = [];
  constructor(private readonly repository: InMemoryFileRepository) {}

  async ownerExists(type: AttachmentOwnerType, id: string) {
    return this.owners.has(`${type}:${id}`);
  }
  async linkUploaded(type: AttachmentOwnerType, ownerId: string, file: StoredFileProps) {
    this.links.push({ type, ownerId, fileId: file.id });
  }
  async list(type: AttachmentOwnerType, ownerId: string) {
    return [...this.repository.rows.values()]
      .filter((row) => row.owner?.type === type && row.owner.id === ownerId && row.deletedAt === null)
      .map(view);
  }
  async find(fileId: string) {
    const row = this.repository.rows.get(fileId);
    return row === undefined || row.deletedAt !== null ? null : view(row);
  }
  async recordDeletion(file: AttachmentView, actorId: string) {
    this.deletions.push({ fileId: file.id, actorId });
  }
}

function view(row: StoredFileProps): AttachmentView {
  return {
    id: row.id,
    originalName: row.originalName,
    contentType: row.contentType,
    sizeBytes: row.sizeBytes,
    sha256: row.sha256,
    classification: row.classification,
    ownerType: row.owner?.type ?? null,
    ownerId: row.owner?.id ?? null,
    uploadedBy: row.uploadedBy.id === null ? null : { id: row.uploadedBy.id, name: 'Ana' },
    retentionUntil: row.retentionUntil,
    createdAt: row.createdAt,
  };
}

function setup() {
  const clock = new FixedClock(now);
  const storage = new InMemoryFileStorage();
  const repository = new InMemoryFileRepository();
  const ids = new UuidV7Generator(clock);
  const directory = new FakeDirectory(repository);
  return {
    clock,
    storage,
    repository,
    directory,
    attach: new AttachFileHandler(new UploadFile({ storage, repository, ids, clock }), directory, clock),
    remove: new DeleteAttachmentHandler(new DeleteFile({ storage, repository, clock }), directory, clock),
    list: new ListAttachmentsHandler(directory, clock),
    get: new GetAttachmentHandler(directory, clock),
    content: new GetAttachmentContentHandler(new GetFileContent({ storage, repository }), directory),
  };
}

const pdf = {
  originalName: 'contrato.pdf',
  contentType: 'application/pdf',
  content: new Uint8Array([37, 80]),
};
const PURCHASING = ['erp:purchasing.read', 'erp:suppliers.write'];
const PAYABLES = ['erp:payables.read', 'erp:payables.write'];

describe('reglas de adjuntos por tipo de dueño', () => {
  it('cada tipo tiene permiso de lectura y los fiscales se conservan 10 años', () => {
    expect(ATTACHMENT_OWNER_TYPES).toContain('supplier_invoice');
    expect(isAttachmentOwnerType('supplier')).toBe(true);
    expect(isAttachmentOwnerType('toString')).toBe(false);
    expect(ownerRuleOf(null)).toBe(ORPHAN_RULE);
    expect(ownerRuleOf('ya_no_existe')).toBe(ORPHAN_RULE);
    expect(retentionUntil(ownerRuleOf('supplier'), now)).toBeUndefined();
    expect(retentionUntil(ownerRuleOf('supplier_invoice'), now)?.getUTCFullYear()).toBe(
      2027 + FISCAL_RETENTION_YEARS,
    );
    // Escribir exige también leer, y lo que genera el sistema no se toca a mano.
    expect(canWrite(ownerRuleOf('supplier'), ['erp:suppliers.write'])).toBe(false);
    expect(canWrite(ownerRuleOf('import_job'), ['erp:imports.run'])).toBe(false);
  });

  it('clasifica el vínculo de la factura de proveedor', () => {
    expect(supplierInvoiceFileKind('application/pdf', 'F001-1.pdf')).toBe('pdf');
    expect(supplierInvoiceFileKind('application/zip', 'R-20100070970-01-F001-1.zip')).toBe('cdr');
    expect(supplierInvoiceFileKind('image/png', 'foto.png')).toBe('other');
  });
});

describe('adjuntos', () => {
  it('adjunta, lista, consulta, descarga y borra un archivo privado', async () => {
    const t = setup();
    const ana = staff(PURCHASING);
    const attached = await t.attach.execute(new AttachFileCommand(ana, 'supplier', OWNER, pdf));
    if (!attached.ok) throw new Error(attached.error.message);
    expect(attached.value).toMatchObject({
      classification: 'private',
      ownerType: 'supplier',
      ownerId: OWNER,
      retentionUntil: null,
      canDelete: true,
    });
    expect(t.directory.links).toEqual([{ type: 'supplier', ownerId: OWNER, fileId: attached.value.id }]);

    const listed = await t.list.execute(new ListAttachmentsQuery(ana, 'supplier', OWNER));
    expect(listed.ok && listed.value.items.map((i) => i.id)).toEqual([attached.value.id]);
    expect(listed.ok && listed.value.canAttach).toBe(true);
    const reader = staff(['erp:purchasing.read']);
    const readOnly = await t.list.execute(new ListAttachmentsQuery(reader, 'supplier', OWNER));
    expect(readOnly.ok && readOnly.value.canAttach).toBe(false);
    expect(readOnly.ok && readOnly.value.items[0]!.canDelete).toBe(false);

    const got = await t.get.execute(new GetAttachmentQuery(reader, attached.value.id));
    expect(got.ok && got.value.originalName).toBe('contrato.pdf');
    const content = await t.content.execute(new GetAttachmentContentQuery(reader, attached.value.id));
    expect(content.ok && [...content.value.content]).toEqual([37, 80]);

    const denied = await t.remove.execute(new DeleteAttachmentCommand(reader, attached.value.id));
    expect(!denied.ok && denied.error.code).toBe('files.forbidden');
    const removed = await t.remove.execute(new DeleteAttachmentCommand(ana, attached.value.id));
    expect(removed.ok).toBe(true);
    expect(t.directory.deletions).toEqual([{ fileId: attached.value.id, actorId: ana.userId }]);
    expect(t.storage.objects.size).toBe(0);
    const gone = await t.get.execute(new GetAttachmentQuery(ana, attached.value.id));
    expect(!gone.ok && gone.error.code).toBe('file.not_found');
    const again = await t.remove.execute(new DeleteAttachmentCommand(ana, attached.value.id));
    expect(!again.ok && again.error.code).toBe('file.not_found');
  });

  it('un fiscal queda en retención y no se borra; sin permiso de lectura no se ve', async () => {
    const t = setup();
    const ana = staff(PAYABLES);
    const attached = await t.attach.execute(new AttachFileCommand(ana, 'supplier_invoice', OWNER, pdf));
    if (!attached.ok) throw new Error(attached.error.message);
    expect(attached.value.classification).toBe('fiscal');
    expect(attached.value.retentionUntil?.getUTCFullYear()).toBe(2037);
    expect(attached.value.canDelete).toBe(false);
    const removed = await t.remove.execute(new DeleteAttachmentCommand(ana, attached.value.id));
    expect(!removed.ok && removed.error.code).toBe('file.retention_active');

    const outsider = staff(PURCHASING);
    const hidden = await t.get.execute(new GetAttachmentQuery(outsider, attached.value.id));
    expect(!hidden.ok && hidden.error.code).toBe('file.not_found');
    const noContent = await t.content.execute(new GetAttachmentContentQuery(outsider, attached.value.id));
    expect(!noContent.ok && noContent.error.code).toBe('file.not_found');
    const noDelete = await t.remove.execute(new DeleteAttachmentCommand(outsider, attached.value.id));
    expect(!noDelete.ok && noDelete.error.code).toBe('file.not_found');
    const noList = await t.list.execute(new ListAttachmentsQuery(outsider, 'supplier_invoice', OWNER));
    expect(!noList.ok && noList.error.code).toBe('files.forbidden');
  });

  it('rechaza tipos desconocidos, documentos inexistentes, permisos faltantes y archivos no permitidos', async () => {
    const t = setup();
    const ana = staff([...PURCHASING, 'erp:imports.run']);
    const unknown = await t.attach.execute(new AttachFileCommand(ana, 'payroll', OWNER, pdf));
    expect(!unknown.ok && unknown.error.code).toBe('files.unknown_owner_type');
    const unknownList = await t.list.execute(new ListAttachmentsQuery(ana, 'payroll', OWNER));
    expect(!unknownList.ok && unknownList.error.code).toBe('files.unknown_owner_type');

    const missing = await t.attach.execute(
      new AttachFileCommand(ana, 'supplier', '0193a1b2-c3d4-7e5f-8a6b-0000000000ff', pdf),
    );
    expect(!missing.ok && missing.error.code).toBe('files.owner_not_found');

    const system = await t.attach.execute(new AttachFileCommand(ana, 'import_job', OWNER, pdf));
    expect(!system.ok && system.error.code).toBe('files.forbidden');
    expect(!system.ok && system.error.message).toContain('sistema');
    const noWrite = await t.attach.execute(
      new AttachFileCommand(staff(['erp:purchasing.read']), 'supplier', OWNER, pdf),
    );
    expect(!noWrite.ok && noWrite.error.message).toContain('erp:suppliers.write');

    const exe = await t.attach.execute(
      new AttachFileCommand(ana, 'supplier', OWNER, { ...pdf, contentType: 'application/x-msdownload' }),
    );
    expect(!exe.ok && exe.error.code).toBe('file.type_not_allowed');
  });

  it('pone un tope de adjuntos por documento', async () => {
    const t = setup();
    const ana = staff(PURCHASING);
    const full = Array.from({ length: MAX_ATTACHMENTS_PER_OWNER }, () => ({}) as AttachmentView);
    t.directory.list = async () => full;
    const result = await t.attach.execute(new AttachFileCommand(ana, 'supplier', OWNER, pdf));
    expect(!result.ok && result.error.code).toBe('files.too_many_attachments');
  });

  it('un archivo sin dueño solo lo ve quien administra el ERP', async () => {
    const t = setup();
    const upload = new UploadFile({
      storage: t.storage,
      repository: t.repository,
      ids: new UuidV7Generator(t.clock),
      clock: t.clock,
    });
    const orphan = await upload.execute({
      ...pdf,
      classification: 'private',
      uploadedBy: { type: 'system', id: null },
    });
    if (!orphan.ok) throw new Error(orphan.error.message);
    const hidden = await t.get.execute(new GetAttachmentQuery(staff(PURCHASING), orphan.value.id));
    expect(hidden.ok).toBe(false);
    const admin = staff(['erp:settings.manage']);
    const shown = await t.get.execute(new GetAttachmentQuery(admin, orphan.value.id));
    expect(shown.ok && shown.value).toMatchObject({ ownerType: null, uploadedBy: null, canDelete: false });
    const blocked = await t.remove.execute(new DeleteAttachmentCommand(admin, orphan.value.id));
    expect(!blocked.ok && blocked.error.code).toBe('files.forbidden');
  });

  it('si falta el contenido en el almacenamiento responde que no existe', async () => {
    const t = setup();
    const ana = staff(PURCHASING);
    const attached = await t.attach.execute(new AttachFileCommand(ana, 'supplier', OWNER, pdf));
    if (!attached.ok) throw new Error(attached.error.message);
    t.storage.objects.clear();
    const content = await t.content.execute(new GetAttachmentContentQuery(ana, attached.value.id));
    expect(!content.ok && content.error.code).toBe('file.content_missing');
  });

  it('si el registro no aparece después de subirlo es un error de la aplicación', async () => {
    const t = setup();
    t.directory.find = async () => null;
    await expect(
      t.attach.execute(new AttachFileCommand(staff(PURCHASING), 'supplier', OWNER, pdf)),
    ).rejects.toThrow('no quedó registrado');
  });
});
