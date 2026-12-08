import { forwardAnalytics } from "./_proxy.js";
export async function onRequestGet({ request }) { return forwardAnalytics(request, "/health"); }