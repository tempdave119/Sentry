import {
  Bell,
  Film,
  LayoutGrid,
  LucideIcon,
  Play,
  Settings,
  Users,
} from 'lucide-react';
import { msg } from '@lingui/core/macro';
import { type I18n } from '@lingui/core';

export type Submenu = {
  href: string;
  label: string;
  active?: boolean;
  icon?: LucideIcon;
};

export type Menu = {
  href: string;
  label: string;
  active?: boolean;
  icon: LucideIcon;
  submenus?: Submenu[];
};

type Group = {
  groupLabel: string;
  menus: Menu[];
};

export function getMenuList(_pathname: string, i18n: I18n): Group[] {
  return [
    {
      groupLabel: '',
      menus: [
        {
          href: '/dashboard',
          label: i18n._(msg`Watch Desk`),
          icon: LayoutGrid,
        },
        {
          href: '/player',
          label: i18n._(msg`Live Preview`),
          icon: Play,
        },
        {
          href: '/streamers',
          label: i18n._(msg`Streamers`),
          icon: Users,
        },
        {
          href: '/sessions',
          label: i18n._(msg`Recordings`),
          icon: Film,
        },
      ],
    },
    {
      groupLabel: i18n._(msg`System`),
      menus: [
        {
          href: '/notifications',
          label: i18n._(msg`Notifications`),
          icon: Bell,
        },
        {
          href: '/config',
          label: i18n._(msg`Settings`),
          icon: Settings,
        },
      ],
    },
  ];
}
