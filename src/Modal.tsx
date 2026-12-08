import { useEffect, useRef, type ReactNode } from "react";

/** A native dialog: Escape and a click outside close it. */
export default function Modal({
  onClose,
  children,
  wide,
}: {
  onClose: () => void;
  children: ReactNode;
  wide?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current!;
    d.showModal();
    return () => d.close();
  }, []);
  return (
    <dialog
      ref={ref}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => e.target === ref.current && onClose()}
      className={`m-auto max-h-[94vh] w-[96vw] overflow-auto rounded-2xl bg-white p-0 shadow-2xl ${wide ? "max-w-7xl" : "max-w-xl"}`}
    >
      {children}
    </dialog>
  );
}
