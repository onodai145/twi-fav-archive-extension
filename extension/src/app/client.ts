import type { UiRequest, UiResponse } from './messages';

export async function request<T>(req: UiRequest): Promise<T> {
  const res = (await browser.runtime.sendMessage(req)) as UiResponse | undefined;
  if (!res) throw new Error('no response from background');
  if (!res.ok) throw new Error(res.error);
  return res.data as T;
}
