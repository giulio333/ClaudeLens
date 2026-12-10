import type { ReactNode } from 'react';
import { fileName } from '../chat/file-view';
import { fileExt } from '../chat/utils';
import { homeRelativePath } from '../shared/projectName';
import { PageHead } from '../shared/PageHead';
import { FileKindIcon } from './FileKindIcon';

/** The head of a page about one file — a project file, a memory topic, a
 *  session's change to a file: the shared `PageHead`, named by the file. */
export function FilePageHead({
  path,
  dir,
  icon,
  children,
}: {
  path: string;
  dir: string;
  icon?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <PageHead
      icon={icon || <FileKindIcon ext={fileExt(path)} />}
      name={fileName(path)}
      sub={homeRelativePath(dir)}
      subTitle={path}
    >
      {children}
    </PageHead>
  );
}
