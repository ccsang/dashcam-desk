export function isSubmissionImageType(type: string): boolean {
  return ['image/png', 'image/jpeg', 'image/webp'].includes(type);
}

type NativeClipboardImage = { mimeType: string; base64: string };
type WebClipboardItem = Pick<ClipboardItem, 'types' | 'getType'>;

export async function submissionClipboardFiles(
  readNative: (() => Promise<NativeClipboardImage | null>) | undefined,
  readWeb: () => Promise<readonly WebClipboardItem[]>,
  pastedFiles?: File[],
): Promise<File[]> {
  if (pastedFiles && (!readNative || pastedFiles.some(file => isSubmissionImageType(file.type))))
    return pastedFiles;

  if (readNative) {
    const image = await readNative();
    if (!image)
      throw new Error('剪贴板中没有图片，请在截图工具中复制图片，或选择图片文件');
    const bytes = Uint8Array.from(atob(image.base64), c => c.charCodeAt(0));
    const extension = image.mimeType.slice('image/'.length);
    return [new File([bytes], `提交截图.${extension}`, { type: image.mimeType })];
  }

  const files: File[] = [];
  for (const item of await readWeb()) {
    const type = item.types.find(isSubmissionImageType);
    if (type) files.push(new File([await item.getType(type)], '提交截图', { type }));
  }
  return files;
}
