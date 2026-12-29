import { useState, type InputHTMLAttributes } from "react";
import { Eye, EyeOff } from "lucide-react";

type PasswordInputProps = Omit<InputHTMLAttributes<HTMLInputElement>, "type">;

export function PasswordInput({ style, disabled, ...props }: PasswordInputProps) {
  const [visible, setVisible] = useState(false);
  const fieldName = (props["aria-label"] ?? props.placeholder ?? "contraseña").toLowerCase();

  return (
    <span className="password-input">
      <input
        {...props}
        type={visible ? "text" : "password"}
        disabled={disabled}
        style={{ ...style, paddingRight: "2.75rem" }}
      />
      <button
        className="password-input-toggle"
        type="button"
        aria-label={`${visible ? "Ocultar" : "Mostrar"} ${fieldName}`}
        aria-pressed={visible}
        title={`${visible ? "Ocultar" : "Mostrar"} ${fieldName}`}
        disabled={disabled}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => setVisible((current) => !current)}
      >
        {visible ? <EyeOff size={18} aria-hidden="true" /> : <Eye size={18} aria-hidden="true" />}
      </button>
    </span>
  );
}
