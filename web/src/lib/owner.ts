// Where this device stands with the owner key, as the server told the page:
// 'off'  the server has no key, so nothing can be changed;
// 'none' this device has not been given the key;
// 'ok'   this device can change settings, send links and sync Saved.
export type Owner = 'off' | 'none' | 'ok';
