import { appScopeUrl, registerAppWorker } from "./pwaRuntime";
import type { apiClient, Session } from "./api";
type Api=ReturnType<typeof apiClient>;
export function supportsPush() {
  return window.isSecureContext && typeof Notification !== "undefined" &&
    "serviceWorker" in navigator && "PushManager" in window;
}
function assertPushSupported() {
  if (!supportsPush()) {
    throw new Error("This browser does not support push. On iPhone or iPad, add Badehaus X to your Home Screen first.");
  }
}
export async function getPushSubscription() {
  if (!supportsPush()) return null;
  const registration = await navigator.serviceWorker.getRegistration(appScopeUrl().href);
  return await registration?.pushManager.getSubscription() ?? null;
}
export async function pushRegistration() {
  assertPushSupported();
  return registerAppWorker();
}
async function waitForActiveWorker(registration: ServiceWorkerRegistration, timeoutMs = 10_000): Promise<ServiceWorkerRegistration> {
  if (registration.active) return registration;
  let timer: number | undefined;
  const ready = navigator.serviceWorker.ready.then(result => result);
  const timeout = new Promise<ServiceWorkerRegistration>((_, reject) => {
    timer = window.setTimeout(() => reject(new Error("Notification worker did not become ready. Try again when the app is online.")), timeoutMs);
  });
  try {
    const result = await Promise.race([ready, timeout]);
    if (!result.active) throw new Error("Notification worker did not become ready. Try again when the app is online.");
    return result;
  } finally {
    if (timer !== undefined) window.clearTimeout(timer);
  }
}
export async function enablePush(api:Api,session:Session) {
  if(!session.userId)throw new Error("Create an account to enable closed-app notifications.");
  assertPushSupported();
  // Browsers such as Safari require the permission request to start during the tap.
  const permission = Notification.permission === "default"
    ? await Notification.requestPermission()
    : Notification.permission;
  if (permission === "denied") throw new Error("Notifications are blocked. Allow them in your browser or device settings.");
  if (permission !== "granted") throw new Error("Notification permission was not granted. Try again when you’re ready.");
  const config=await api.memberRequest<{publicKey:string;configured:boolean}>(session.sessionToken,"/notifications/push");if(!config.configured)throw new Error("Closed-app notifications are not available until the app’s public URL is configured.");
  const registration=await waitForActiveWorker(await pushRegistration());
  const key=config.publicKey.replace(/-/g,"+").replace(/_/g,"/");const bytes=Uint8Array.from(atob(key+"=".repeat((4-key.length%4)%4)),c=>c.charCodeAt(0));
  const subscription=await registration.pushManager.getSubscription() ?? await registration.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:bytes});
  try {await api.memberRequest(session.sessionToken,"/notifications/push",subscription.toJSON());}catch(e){await subscription.unsubscribe();throw e;}
  return subscription;
}
export async function disablePush(api:Api,session:Session) {
  const subscription = await getPushSubscription();
  if (!subscription) return;
  try {
    await subscription.unsubscribe();
  } finally {
    await api.memberRequest(session.sessionToken, "/notifications/push", { endpoint: subscription.endpoint }, "DELETE");
  }
}
