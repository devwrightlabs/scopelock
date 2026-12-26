export function ScopeLockLogo({ size = 32 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 40 40"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
    >
      <rect width="40" height="40" rx="10" fill="#0f766e" />
      <path
        d="M20 6L31 10.5V19.2C31 26.1 26.3 31.8 20 34C13.7 31.8 9 26.1 9 19.2V10.5L20 6Z"
        fill="#0f172a"
        stroke="#5eead4"
        strokeWidth="1.8"
      />
      <rect x="15.5" y="18.5" width="9" height="7.5" rx="2" fill="#f59e0b" />
      <path
        d="M17.2 18.5V16.2C17.2 14.6 18.45 13.4 20 13.4C21.55 13.4 22.8 14.6 22.8 16.2V18.5"
        stroke="#f8fafc"
        strokeWidth="2"
        strokeLinecap="round"
      />
      <circle cx="20" cy="22" r="1.2" fill="#0f172a" />
    </svg>
  );
}
