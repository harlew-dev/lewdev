import type { ForwardBind, PortVisibility } from "@lewdev/core";
import type { ScrollBoxRenderable } from "@opentui/core";
import { useEffect, useRef } from "react";

import { Field, FormButton, Panel, SegmentedRow } from "../components";
import {
  FORWARD_BIND_OPTIONS,
  PORT_PROTOCOL_OPTIONS,
  PORT_VISIBILITY_OPTIONS,
  type PortProtocol,
  protocolLabel,
  protocolOption,
  visibilityLabel,
  visibilityOption,
} from "../port-options";
import { colors } from "../theme";

export interface PortFormValues {
  field: "protocol" | "port" | "localPort" | "bind" | "visibility" | "submit";
  port: string;
  protocol: PortProtocol;
  visibility: PortVisibility;
  /** Local forwards only. Blank picks the sandbox port, or the next free one. */
  localPort: string;
  bind: ForwardBind;
}

export const EMPTY_PORT_FORM: PortFormValues = {
  field: "protocol",
  port: "",
  protocol: "http",
  visibility: "public",
  localPort: "",
  bind: "localhost",
};

interface OpenPortScreenProps {
  form: PortFormValues;
  protocolMenuOpen: boolean;
  protocolMenuIndex: number;
  visibilityMenuOpen: boolean;
  visibilityMenuIndex: number;
  error: string | null;
}

export function OpenPortScreen({
  form,
  protocolMenuOpen,
  protocolMenuIndex,
  visibilityMenuOpen,
  visibilityMenuIndex,
  error,
}: OpenPortScreenProps) {
  const activeProtocol = protocolMenuOpen
    ? (PORT_PROTOCOL_OPTIONS[protocolMenuIndex] ?? PORT_PROTOCOL_OPTIONS[0])
    : protocolOption(form.protocol);
  const activeVisibility = visibilityMenuOpen
    ? (PORT_VISIBILITY_OPTIONS[visibilityMenuIndex] ?? PORT_VISIBILITY_OPTIONS[0])
    : visibilityOption(form.visibility);
  const scrollRef = useRef<ScrollBoxRenderable | null>(null);
  const local = form.protocol === "local";

  useEffect(() => {
    scrollRef.current?.scrollChildIntoView(`open-port-${form.field}`, { align: "nearest" });
  }, [form.field]);

  return (
    <scrollbox ref={scrollRef} flexGrow={1} flexShrink={1} width="100%" scrollY>
      <Panel title="Open port" width={72}>
        <text fg={colors.text}>
          {local
            ? "Forward a sandbox port to this computer over lewdev's private SSH connection."
            : "Expose a port on the sandbox through the AerolVM gateway."}
        </text>
        <box flexDirection="column" gap={1}>
          <box id="open-port-protocol" flexDirection="column" gap={1}>
            <Field
              label="Protocol"
              value={protocolLabel(form.protocol)}
              active={form.field === "protocol"}
              cursor={false}
              trailing={protocolMenuOpen ? "▴" : "▾"}
            />
            {protocolMenuOpen ? (
              <box flexDirection="column" flexShrink={0}>
                {PORT_PROTOCOL_OPTIONS.map((option, index) => {
                  const isCursor = index === protocolMenuIndex;
                  const isCurrent = option.value === form.protocol;
                  return (
                    <box
                      key={option.value}
                      flexDirection="row"
                      height={1}
                      paddingLeft={1}
                      paddingRight={1}
                      backgroundColor={isCursor ? colors.selection : colors.panelAlt}
                    >
                      <box width={2}>
                        <text fg={isCursor ? colors.accent : colors.muted}>
                          {isCursor ? "›" : " "}
                        </text>
                      </box>
                      <text fg={isCurrent ? colors.accent : colors.text}>{option.label}</text>
                    </box>
                  );
                })}
              </box>
            ) : null}
            <text fg={colors.muted} wrapMode="word">
              {activeProtocol?.description ?? ""}
            </text>
            {form.protocol === "tcp" ? (
              <text fg={colors.warning} wrapMode="word">
                TCP ports are always public: anyone with the address can connect.
              </text>
            ) : null}
          </box>
          <box id="open-port-port">
            <Field
              label={local ? "Sandbox port" : "Port"}
              value={form.port}
              active={form.field === "port"}
              placeholder={local ? "3000" : "8080"}
            />
          </box>
          {local ? (
            <>
              <box id="open-port-localPort" flexDirection="column">
                <Field
                  label="Local port"
                  value={form.localPort}
                  active={form.field === "localPort"}
                  placeholder="same, or next free"
                />
                <text fg={colors.muted} wrapMode="word">
                  The port on this computer, e.g. sandbox 80 → local 8000. Leave blank to use the
                  sandbox port, or the next free one.
                </text>
              </box>
              <box id="open-port-bind" flexDirection="column" gap={1}>
                <SegmentedRow
                  label="Reachable from"
                  options={FORWARD_BIND_OPTIONS}
                  selected={form.bind}
                  active={form.field === "bind"}
                  labelWidth={16}
                />
                {form.bind === "lan" ? (
                  <text fg={colors.warning} wrapMode="word">
                    Devices on your local network can connect to this port, with no login.
                  </text>
                ) : (
                  <text fg={colors.muted} wrapMode="word">
                    Only programs on this computer can connect (127.0.0.1).
                  </text>
                )}
              </box>
              <text fg={colors.muted} wrapMode="word">
                The forward keeps running in the background after lewdev closes. Stop it from Ports
                or with `lewdev forward stop`.
              </text>
            </>
          ) : null}
          {form.protocol === "http" ? (
            <box id="open-port-visibility" flexDirection="column" gap={1}>
              <Field
                label="Visibility"
                value={visibilityLabel(form.visibility)}
                active={form.field === "visibility"}
                cursor={false}
                trailing={visibilityMenuOpen ? "▴" : "▾"}
              />
              {visibilityMenuOpen ? (
                <box flexDirection="column" flexShrink={0}>
                  {PORT_VISIBILITY_OPTIONS.map((option, index) => {
                    const isCursor = index === visibilityMenuIndex;
                    const isCurrent = option.value === form.visibility;
                    return (
                      <box
                        key={option.value}
                        flexDirection="row"
                        height={1}
                        paddingLeft={1}
                        paddingRight={1}
                        backgroundColor={isCursor ? colors.selection : colors.panelAlt}
                      >
                        <box width={2}>
                          <text fg={isCursor ? colors.accent : colors.muted}>
                            {isCursor ? "›" : " "}
                          </text>
                        </box>
                        <text fg={isCurrent ? colors.accent : colors.text}>{option.label}</text>
                      </box>
                    );
                  })}
                </box>
              ) : null}
              <text fg={colors.muted} wrapMode="word">
                {activeVisibility?.description ?? ""}
              </text>
            </box>
          ) : null}
        </box>
        {error ? (
          <text fg={colors.error} wrapMode="word">
            {error}
          </text>
        ) : null}

        <box id="open-port-submit">
          <FormButton
            label={local ? "Start forward" : "Open port"}
            active={form.field === "submit"}
          />
        </box>
      </Panel>
    </scrollbox>
  );
}
