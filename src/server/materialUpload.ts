import { rmSync } from "node:fs";
import { basename, join, relative, resolve } from "node:path";
import multer from "multer";
import { secureDirectory, secureFile } from "./file-permissions";

const MAX_MATERIAL_SIZE = 50 * 1024 * 1024;
const MAX_BACKUP_SIZE = 500 * 1024 * 1024;

export const projectMaterialUpload = multer({
  storage: multer.diskStorage({
    destination(request, _file, callback) {
      const directory = join(materialStorageRoot(), safeSegment(String(request.params.id)));
      secureDirectory(directory);
      callback(null, directory);
    },
    filename(_request, file, callback) {
      const unique = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      callback(null, `${unique}-${safeFileName(file.originalname)}`);
    }
  }),
  limits: { fileSize: MAX_MATERIAL_SIZE, files: 1 }
});

export const workspaceMaterialUpload = multer({
  storage: multer.diskStorage({
    destination(_request, _file, callback) {
      const directory = join(materialStorageRoot(), "_workspace");
      secureDirectory(directory);
      callback(null, directory);
    },
    filename(_request, file, callback) {
      const unique = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      callback(null, `${unique}-${safeFileName(file.originalname)}`);
    }
  }),
  limits: { fileSize: MAX_MATERIAL_SIZE, files: 1 }
});

export const projectBackupUpload = multer({
  storage: multer.diskStorage({
    destination(_request, _file, callback) {
      const directory = importDirectory();
      secureDirectory(directory);
      callback(null, directory);
    },
    filename(_request, _file, callback) {
      callback(null, `${Date.now()}_${Math.random().toString(36).slice(2, 8)}.specpilot-project.json`);
    }
  }),
  limits: { fileSize: MAX_BACKUP_SIZE, files: 1 }
});

export const workspaceResourceUpload = multer({
  storage: multer.diskStorage({
    destination(_request, _file, callback) { const directory = importDirectory(); secureDirectory(directory); callback(null, directory); },
    filename(_request, _file, callback) { callback(null, `${Date.now()}_${Math.random().toString(36).slice(2, 8)}.specpilot-workspace.json`); }
  }),
  limits: { fileSize: MAX_BACKUP_SIZE, files: 1 }
});

export function uploadedStorageKey(file: Express.Multer.File) {
  secureFile(file.path);
  return relative(materialStorageRoot(), resolve(file.path));
}

export function secureUploadedFile(file: Express.Multer.File) { secureFile(file.path); return file; }

export function removeUploadedFile(file: Express.Multer.File) { rmSync(file.path, { force: true }); }

function materialStorageRoot() { return secureDirectory(resolve(process.env.SPECPILOT_MATERIAL_DIR || ".specpilot/materials")); }
function importDirectory() { return secureDirectory(resolve(process.env.SPECPILOT_DATA_DIR || ".specpilot", "imports")); }
function safeSegment(value: string) { return value.replace(/[^a-zA-Z0-9._-]/g, "_"); }
function safeFileName(value: string) { return basename(value).replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 120) || "material.bin"; }
