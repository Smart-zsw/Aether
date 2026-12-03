/**
 * 界面图标：使用 Lucide 图标（ISC 许可，https://lucide.dev），只打包用到的图标。
 * name 为本项目内的语义名称，便于统一替换。
 */
import { h } from 'preact';
import {
  LayoutDashboard, Rss, Workflow, MonitorSmartphone, Send, Settings, Plus, RefreshCw, Copy, QrCode, Trash2, GripVertical, Pencil,
  ChevronLeft, ChevronRight, Check, TriangleAlert, Info, X, Menu, ExternalLink, LogOut, Eye, Download, Search, Sun, Moon, SunMoon,
  History, ArrowRight, CornerDownRight, Server, Gauge, CalendarClock, Filter, Clock, Network, Ellipsis, Power,
} from 'lucide';

const ICONS = {
  overview: LayoutDashboard, subs: Rss, process: Workflow, clients: MonitorSmartphone, publish: Send, settings: Settings,
  plus: Plus, refresh: RefreshCw, copy: Copy, qr: QrCode, trash: Trash2, grip: GripVertical, edit: Pencil,
  chevronLeft: ChevronLeft, chevronRight: ChevronRight, check: Check, warn: TriangleAlert, info: Info, x: X, menu: Menu,
  external: ExternalLink, logout: LogOut, eye: Eye, download: Download, search: Search, sun: Sun, moon: Moon, auto: SunMoon,
  activity: History, arrowRight: ArrowRight, corner: CornerDownRight, server: Server, gauge: Gauge, calendar: CalendarClock,
  filter: Filter, clock: Clock, nodes: Network, more: Ellipsis, power: Power,
};

export function Icon({ name, size = 16, label, stroke = 2 }) {
  const node = ICONS[name] || ICONS.info;
  return h('svg', {
    width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': stroke,
    'stroke-linecap': 'round', 'stroke-linejoin': 'round', class: 'icon',
    'aria-hidden': label ? undefined : 'true', role: label ? 'img' : undefined, 'aria-label': label,
  }, node.map(([tag, attrs], i) => h(tag, Object.assign({ key: i }, attrs))));
}
