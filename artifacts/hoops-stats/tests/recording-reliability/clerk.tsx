// Used ONLY by the isolated reliability Vite server. No credentials or accounts.
import type { PropsWithChildren } from "react";
const getToken = async () => "synthetic-test-not-a-token";
const user = { id: "synthetic", createdAt: new Date(0) };
export const useAuth = () => ({ getToken, isLoaded: true, isSignedIn: true });
export const useUser = () => ({ user, isLoaded: true });
export const useClerk = () => ({ signOut: async () => {} });
export const ClerkProvider = ({ children }: PropsWithChildren) => children;
export const Show = ({ children }: PropsWithChildren) => children;
export const SignIn = () => null;
export const SignUp = () => null;
export const UserButton = () => null;
export const publishableKeyFromHost = () => "synthetic";
