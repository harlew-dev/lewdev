// Source: ui.harlew.com
// Component: confirmation-dialog
// Version: 0.12.0

import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { useAction } from "@/lib/lewui/use-action";
import { useOpenCount } from "@/lib/lewui/use-open-count";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogDescription, DialogFooter, DialogTitle } from "@/components/ui/dialog";
import { ErrorNotice } from "@/components/ui/feedback";
import { Field, Fieldset, Label } from "@/components/ui/fieldset";
import { Input } from "@/components/ui/input";
// The confirm button's style for each variant.
const confirmVariants = { danger: "danger", default: "primary" } as const;
type ConfirmationDialogProps = {
  open: boolean;
  onClose: () => void;
  title: string;
  description: string;
  // The confirm button's label, e.g. "Delete project".
  confirm: string;
  // "danger" for destructive actions: a red confirm button.
  variant?: keyof typeof confirmVariants;
  // Keeps the confirm button off, e.g. until a name is typed, and why
  // ("Fill in required fields"), shown on the button.
  disabled?: boolean;
  disabledReason?: string;
  onConfirm: () => Promise<unknown>;
  // Runs after the dialog has closed on success (a toast, navigation).
  onConfirmed?: () => unknown;
  // Handles a failure itself (an error on a field); return true to keep it
  // out of the dialog's error notice.
  onError?: (error: unknown) => boolean | void;
  // More to read that isn't a field (the sign-up's word on blocked
  // addresses), below the description.
  body?: ReactNode;
  // Extra fields (password), disabled while confirming.
  children?: ReactNode;
  // A built-in type-to-confirm field: the confirm button stays off until the
  // value matches exactly.
  confirmText?: string;
  // The built-in field's label; defaults to "Type {confirmText} to confirm".
  confirmLabel?: ReactNode;
};
// Every "are you sure?": a title, what will happen, and Cancel or confirm.
// Confirming runs onConfirm: the button shows loading, a double click
// confirms once, and the dialog can't close until it settles. A failure keeps
// it open, with the error and the typed fields. Each opening starts clean.
export function ConfirmationDialog(props: ConfirmationDialogProps) {
  const opened = useOpenCount(props.open);
  // Read by the dialog's own dismiss requests. The form reports its busy
  // state here so Escape and a backdrop click do nothing mid-save.
  const busy = useRef(false);
  return (
    <Dialog
      open={props.open}
      onClose={() => {
        if (!busy.current) props.onClose();
      }}
      size="sm"
    >
      <ConfirmationForm
        key={opened}
        {...props}
        onBusyChange={(value) => {
          busy.current = value;
        }}
      />
    </Dialog>
  );
}
type FormProps = ConfirmationDialogProps & {
  onBusyChange: (busy: boolean) => void;
};
function ConfirmationForm({
  onClose,
  title,
  description,
  confirm,
  variant = "default",
  disabled = false,
  disabledReason,
  onConfirm,
  onConfirmed,
  onError,
  body,
  children,
  confirmText,
  confirmLabel,
  onBusyChange,
}: FormProps) {
  const action = useAction(
    async () => {
      await onConfirm();
      onClose();
      await onConfirmed?.();
    },
    { onError },
  );
  const [typed, setTyped] = useState("");
  useEffect(() => {
    onBusyChange(action.busy);
  }, [action.busy, onBusyChange]);
  useEffect(() => () => onBusyChange(false), [onBusyChange]);
  const mismatch = confirmText !== undefined && typed !== confirmText;
  const confirmDisabled = disabled || mismatch;
  const reason = mismatch
    ? `Type ${confirmText} to confirm`
    : disabledReason;
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (confirmDisabled || action.busy) return;
    await action.run();
  }
  const close = () => !action.busy && onClose();
  return (
    <form onSubmit={submit}>
      <DialogTitle>{title}</DialogTitle>
      <DialogDescription>{description}</DialogDescription>
      {action.error.message && (
        <ErrorNotice error={action.error} className="mt-6" />
      )}
      {(body || children || confirmText !== undefined) && (
        <DialogBody className="space-y-6">
          {body}
          <Fieldset disabled={action.busy}>
            {confirmText !== undefined && (
              <Field>
                <Label>
                  {confirmLabel ?? (
                    <>
                      Type <span className="font-mono">{confirmText}</span> to
                      confirm
                    </>
                  )}
                </Label>
                <Input
                  name="confirmText"
                  autoComplete="off"
                  spellCheck={false}
                  value={typed}
                  onChange={(event) => setTyped(event.currentTarget.value)}
                />
              </Field>
            )}
            {children}
          </Fieldset>
        </DialogBody>
      )}
      <DialogFooter>
        <Button variant="ghost" type="button" onClick={close} disabled={action.busy}>
          Cancel
        </Button>
        <Button
          type="submit"
          variant={confirmVariants[variant]}
          loading={action.loading}
          disabled={confirmDisabled}
          disabledReason={reason}
        >
          {confirm}
        </Button>
      </DialogFooter>
    </form>
  );
}
