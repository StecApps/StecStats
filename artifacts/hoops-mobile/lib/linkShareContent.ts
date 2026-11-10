import { Platform, type ShareContent } from 'react-native';

/**
 * iOS treats message and url as separate activity items. Embedding the same
 * URL in both creates duplicate Messages link cards. Android ignores url,
 * so it needs the link in message instead.
 */
export function linkShareContent(url: string, caption?: string, title?: string): ShareContent {
  return Platform.OS === 'ios'
    ? { ...(title ? { title } : {}), ...(caption ? { message: caption } : {}), url }
    : { ...(title ? { title } : {}), message: caption ? `${caption} ${url}` : url };
}
