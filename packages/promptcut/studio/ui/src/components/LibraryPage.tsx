import { AppLibrary } from './library/AppLibrary';

export function LibraryPage({ projectId }: { projectId: string | null }) {
  return <AppLibrary projectId={projectId} />;
}
