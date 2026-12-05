export function Button({ children, variant }: { children: React.ReactNode; variant?: 'solid' | 'ghost' }) {
  return <button className={variant}>{children}</button>
}
