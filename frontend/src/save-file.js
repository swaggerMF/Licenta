import { STANDALONE } from './platform.js';

// Desktop: normal browser download. Android WebView ignores <a download> for blob URLs,
// so the file is written to the app cache and handed to the system share sheet
// (Files, Drive, e-mail...). The user chooses where sensitive exports go.
export async function saveTextFile(name, content, type) {
  if (STANDALONE) {
    const [{ Filesystem, Directory, Encoding }, { Share }] = await Promise.all([import('@capacitor/filesystem'), import('@capacitor/share')]);
    const { uri } = await Filesystem.writeFile({ path: `exports/${name}`, data: content, directory: Directory.Cache, encoding: Encoding.UTF8, recursive: true });
    await Share.share({ title: name, files: [uri] });
    return;
  }
  const url = URL.createObjectURL(new Blob([content], { type: `${type};charset=utf-8` }));
  const link = document.createElement('a'); link.href = url; link.download = name; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
