import { Class, Folder } from '../types';

export interface SearchHit {
  kind: 'folder' | 'class';
  id: number;
  label: string;
  // For a class, the folder it lives in.
  context?: string;
  to: string;
}

export const MAX_SEARCH_HITS = 8;

// Folders and classes whose name contains the query. Names that start with it come first, then
// folders before classes, then A to Z. A class with no folder is skipped: it has no page to open.
export function searchHits(query: string, folders: Folder[], classes: Class[], limit = MAX_SEARCH_HITS): SearchHit[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [];
  const folderNames = new Map(folders.map((folder) => [folder.id, folder.name]));

  const hits: SearchHit[] = [
    ...folders.map((folder): SearchHit => ({ kind: 'folder', id: folder.id, label: folder.name, to: `/folders/${folder.id}` })),
    ...classes.flatMap((item): SearchHit[] => (item.folder_id === null ? [] : [{
      kind: 'class', id: item.id, label: item.name, context: folderNames.get(item.folder_id),
      to: `/folders/${item.folder_id}/classes/${item.id}`,
    }])),
  ].filter((hit) => hit.label.toLowerCase().includes(needle));

  const rank = (hit: SearchHit) => (hit.label.toLowerCase().startsWith(needle) ? 0 : 1);
  return hits
    .sort((a, b) => rank(a) - rank(b) || (a.kind === b.kind ? 0 : a.kind === 'folder' ? -1 : 1) || a.label.localeCompare(b.label))
    .slice(0, limit);
}
