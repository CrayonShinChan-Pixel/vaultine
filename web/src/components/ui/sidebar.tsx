import * as React from 'react';
import { cn } from '@/lib/utils';

/**
 * Sidebar primitives in the shadcn/ui style, adapted to this project's
 * Base UI foundation. The registry `sidebar` item depends on Radix, so the
 * layout shell is composed from these local primitives instead.
 */
function Sidebar({ className, ...props }: React.ComponentProps<'aside'>) {
  return (
    <aside
      data-slot="sidebar"
      className={cn('bg-sidebar text-sidebar-foreground flex shrink-0 flex-col border-r', className)}
      {...props}
    />
  );
}

function SidebarHeader({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="sidebar-header" className={cn('flex min-h-16 items-center gap-2 border-b px-4', className)} {...props} />;
}

function SidebarContent({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="sidebar-content" className={cn('min-h-0 flex-1 overflow-y-auto px-3 py-4', className)} {...props} />;
}

function SidebarFooter({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="sidebar-footer" className={cn('border-t p-3', className)} {...props} />;
}

function SidebarGroup({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="sidebar-group" className={cn('space-y-1', className)} {...props} />;
}

function SidebarGroupLabel({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="sidebar-group-label"
      className={cn('text-muted-foreground px-3 pt-1 pb-1.5 text-sm font-medium', className)}
      {...props}
    />
  );
}

function SidebarMenu({ className, ...props }: React.ComponentProps<'ul'>) {
  return <ul data-slot="sidebar-menu" className={cn('space-y-1', className)} {...props} />;
}

function SidebarMenuItem({ className, ...props }: React.ComponentProps<'li'>) {
  return <li data-slot="sidebar-menu-item" className={className} {...props} />;
}

function SidebarMenuButton({
  className,
  isActive = false,
  collapsed = false,
  children,
  ...props
}: React.ComponentProps<'button'> & { isActive?: boolean; collapsed?: boolean }) {
  return (
    <button
      type="button"
      data-slot="sidebar-menu-button"
      data-active={isActive || undefined}
      aria-current={isActive ? 'page' : undefined}
      className={cn(
        'relative flex min-h-11 w-full cursor-pointer items-center gap-3 rounded-md px-3 py-2 text-left text-[15px] font-medium transition-colors outline-none',
        'hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:ring-ring/50 focus-visible:ring-[3px]',
        '[&_svg]:size-5 [&_svg]:shrink-0',
        isActive && 'bg-sidebar-accent text-sidebar-accent-foreground font-semibold before:bg-sidebar-primary before:absolute before:inset-y-2 before:left-0 before:w-1 before:rounded-full',
        collapsed && 'lg:justify-center lg:px-0',
        className,
      )}
      {...props}
    >
      {children}
    </button>
  );
}

function SidebarInset({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="sidebar-inset" className={cn('flex min-w-0 flex-1 flex-col', className)} {...props} />;
}

export {
  Sidebar,
  SidebarHeader,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuItem,
  SidebarMenuButton,
  SidebarInset,
};
