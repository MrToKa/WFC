import type { Request, Response } from 'express';
import type { Source } from '../../shared/equipmentDocuments.js';
import { withTransaction } from '../utils/transaction.js';
import { removeLibraryFile } from '../services/equipmentDocuments.js';
import { EquipmentError } from '../services/equipmentError.js';
import {
  deleteObject,
  getProjectBucket,
  getTemplateBucket,
} from '../services/objectStorageService.js';
export function removeFile(source: Source) {
  return async (req: Request, res: Response) => {
    try {
      const { projectId, fileId, templateId, versionId } = req.params;
      const local = source === 'Files';
      if (local && !req.userId) {
        res.sendStatus(401);
        return;
      }
      const keys = await withTransaction((db) =>
        removeLibraryFile(
          db,
          source,
          local ? fileId : templateId,
          versionId,
          projectId,
          local && !req.canEditProject ? req.userId : undefined,
        ),
      );
      for (const key of keys) {
        try {
          await deleteObject(local ? getProjectBucket() : getTemplateBucket(), key);
        } catch (error) {
          console.warn('Storage cleanup failed after file removal', error);
        }
      }
      res.status(204).end();
    } catch (e) {
      if (e instanceof EquipmentError) {
        res.status(e.status).json({ error: e.message });
        return;
      }
      console.error('File removal failed', e);
      res.status(500).json({ error: 'Failed to delete file.' });
    }
  };
}
