export const OPEN_COOKIES_EVENT = 'restura:open-cookies';

/** Open the Cookies dialog from anywhere in the app (`CookieManagerHost` listens). */
export function openCookieManager(): void {
  window.dispatchEvent(new Event(OPEN_COOKIES_EVENT));
}
