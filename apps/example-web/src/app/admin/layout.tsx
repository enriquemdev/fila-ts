import { AdminPanel } from './admin-panel';

export default function AdminLayout({ children }: LayoutProps<'/admin'>) {
  return <AdminPanel>{children}</AdminPanel>;
}
