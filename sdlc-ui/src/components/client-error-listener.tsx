"use client";

import { useEffect } from "react";
import { listenForClientErrors } from "@/lib/client-errors";

export function ClientErrorListener() {
  useEffect(listenForClientErrors, []);
  return null;
}
