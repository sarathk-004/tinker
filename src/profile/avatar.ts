import { api } from '../document/instance';
import { useWorkspaceStore } from '../workspace/workspaceStore';

/** The profile picture: the only thing about you there is to change. */
export const AVATAR_SIDE = 256;
const ACCEPTED = /^image\/(png|jpeg|webp)$/;

/** Crop to a centred square, shrink to 256 px and re-encode as JPEG in the browser, so uploads are small and never carry the original file's extras. */
export async function prepareAvatar(file: File): Promise<{ contentType: 'image/jpeg'; data: string }> {
  if (!ACCEPTED.test(file.type)) throw new Error('Choose a PNG, JPEG or WebP picture.');
  if (file.size > 10 * 1024 * 1024) throw new Error('That picture is too large. Choose one under 10 MB.');
  const bitmap = await createImageBitmap(file).catch(() => {
    throw new Error('That picture could not be read.');
  });
  const side = Math.min(bitmap.width, bitmap.height);
  const canvas = document.createElement('canvas');
  canvas.width = AVATAR_SIDE;
  canvas.height = AVATAR_SIDE;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Pictures are not available in this browser.');
  ctx.drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, AVATAR_SIDE, AVATAR_SIDE);
  bitmap.close();
  const dataUrl = canvas.toDataURL('image/jpeg', 0.85);
  return { contentType: 'image/jpeg', data: dataUrl.slice(dataUrl.indexOf(',') + 1) };
}

export async function uploadAvatar(file: File): Promise<void> {
  const { contentType, data } = await prepareAvatar(file);
  const { updatedAt } = await api.saveAvatar(contentType, data);
  const user = useWorkspaceStore.getState().user;
  if (user) useWorkspaceStore.setState({ user: { ...user, avatarUpdatedAt: updatedAt } });
  avatarCache.url = `data:${contentType};base64,${data}`;
  avatarCache.stamp = updatedAt;
  avatarListeners.forEach((l) => l());
}

export async function removeAvatar(): Promise<void> {
  await api.removeAvatar();
  const user = useWorkspaceStore.getState().user;
  if (user) useWorkspaceStore.setState({ user: { ...user, avatarUpdatedAt: null } });
  avatarCache.url = null;
  avatarCache.stamp = null;
  avatarListeners.forEach((l) => l());
}

/** The picture is fetched once per change (keyed by its stamp from /me) and kept in memory as a data URL. */
export const avatarCache: { url: string | null; stamp: string | null } = { url: null, stamp: null };
export const avatarListeners = new Set<() => void>();

export async function loadAvatar(stamp: string | null): Promise<string | null> {
  if (!stamp) return null;
  if (avatarCache.stamp === stamp && avatarCache.url) return avatarCache.url;
  const pic = await api.avatar();
  avatarCache.url = `data:${pic.contentType};base64,${pic.data}`;
  avatarCache.stamp = pic.updatedAt;
  return avatarCache.url;
}
