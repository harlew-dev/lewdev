import "@xterm/xterm/css/xterm.css";
import "./styles.css";

import { forwardRef, StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { type LinkProps, LinkProvider } from "@/components/ui/link";
import { Toaster } from "@/components/ui/toast";
import { App } from "./app";
import { RpcClient } from "./rpc";

/** Routes are hash links (`#/…`), so a plain anchor already navigates in place. */
const HashLink = forwardRef<HTMLAnchorElement, LinkProps>(function HashLink(
  { reloadDocument: _reload, ...props },
  ref,
) {
  return <a ref={ref} {...props} />;
});

// Follow the system's light or dark setting; lewui's dark variant reads this class.
const darkQuery = window.matchMedia("(prefers-color-scheme: dark)");
const applyScheme = () => document.documentElement.classList.toggle("dark", darkQuery.matches);
applyScheme();
darkQuery.addEventListener("change", applyScheme);

const rpc = new RpcClient(
  `${window.location.protocol === "https:" ? "wss" : "ws"}://${window.location.host}/ws`,
);
const element = document.getElementById("root");
if (element) {
  createRoot(element).render(
    <StrictMode>
      <LinkProvider component={HashLink}>
        <App rpc={rpc} />
        <Toaster />
      </LinkProvider>
    </StrictMode>,
  );
}
