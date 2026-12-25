import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { extractDocxToMarkdown } from '../src/domain/material/officeDocument';

const [docxPath, projectId] = process.argv.slice(2);
if (!docxPath || !projectId) throw new Error('Usage: node --import tsx scripts/sync-docx-material.mts DOCUMENT.docx PROJECT_ID');
const baseUrl = process.env.SPECPILOT_BRIDGE_URL || 'http://127.0.0.1:4317';
const bytes = readFileSync(docxPath);
const extracted = extractDocxToMarkdown(bytes);
// Use the live application API so the writer retains versioning and repository ownership.
const response = await fetch(`${baseUrl}/api/projects/${encodeURIComponent(projectId)}/materials`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ type: 'document', purpose: 'constraint', sourceKind: 'document',
    name: basename(docxPath), label: basename(docxPath), content: extracted.markdown,
    mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', size: bytes.length })
});
if (!response.ok) throw new Error(`Material sync HTTP ${response.status}: ${await response.text()}`);
console.log(`Updated project material: ${projectId}, ${extracted.tableCount} tables`);
