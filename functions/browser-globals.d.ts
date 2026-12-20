// Shared campaign rules in src/ mention these browser globals only behind
// runtime checks or in browser-only paths. The app project typechecks them
// against the DOM library; here they only need to exist.
declare const window: any;
declare const document: any;
declare const localStorage: any;
declare type HTMLCanvasElement = any;
declare function requestIdleCallback(callback: () => void, options?: { timeout?: number }): number;
