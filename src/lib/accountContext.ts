import { createContext, useContext } from "react";
import type { CloudAccount } from "./cloudMapsApi";

export type AccountControls = {
  /** Signed-in account, or null when working locally. */
  account: CloudAccount | null;
  openSignIn: () => void;
  openAccount: () => void;
};

export const AccountContext = createContext<AccountControls | null>(null);

export function useAccountControls(): AccountControls | null {
  return useContext(AccountContext);
}
