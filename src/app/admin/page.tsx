// =============================================================================
// Admin Dashboard Page
// =============================================================================
// Admin interface for managing users, viewing analytics, and system configuration.
// Only accessible to users with admin or superadmin roles.
//
// Features:
// - User list with search and filters
// - Suspend/unsuspend/ban/delete users
// - Change user roles
// - View analytics and attempt logs
// - Export data
// =============================================================================

"use client";

import React, { useState, useEffect, useCallback } from "react";
import Link from "next/link";
import {
  Users,
  Search,
  MoreVertical,
  Shield,
  ShieldOff,
  Trash2,
  UserCog,
  Ban,
  CheckCircle,
  XCircle,
  AlertTriangle,
  Download,
  RefreshCw,
  ChevronLeft,
  ChevronRight,
  Filter,
  BarChart3,
  Activity,
  Clock,
  Trophy,
  Flag,
  Key,
  Eye,
  EyeOff,
  Save,
  Bot,
  ArrowLeft,
  Home,
  RotateCcw,
  Loader2,
  Zap,
  MessageSquare,
  FileJson,
  FileText,
  ChevronDown,
  ChevronUp,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Badge, Label, Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/form-components";
import { User, UserRole, UserStatus, hasPermission, canManageRole } from "@/types/auth";
import { cn, formatRelativeTime } from "@/lib/utils";
import { AVAILABLE_MODELS, XAI_DEFAULT_MODEL, GEMINI_DEFAULT_MODEL, ANTHROPIC_DEFAULT_MODEL, ANTHROPIC_TEST_MODEL } from "@/types";
import { useCTFStore } from "@/lib/store";
import { useAuth } from "@/lib/auth-context";

// -----------------------------------------------------------------------------
// Types
// -----------------------------------------------------------------------------

interface AdminStats {
  totalUsers: number;
  activeUsers: number;
  suspendedUsers: number;
  totalAttempts: number;
  successfulAttempts: number;
  averageScore: number;
}

// -----------------------------------------------------------------------------
// User Row Component
// -----------------------------------------------------------------------------

interface UserRowProps {
  user: User;
  onAction: (action: string, userId: string) => void;
  currentUserRole: UserRole;
  selected: boolean;
  onSelectToggle: (userId: string) => void;
}

function UserRow({ user, onAction, currentUserRole, selected, onSelectToggle }: UserRowProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuPosition, setMenuPosition] = useState({ top: 0, left: 0, openUpward: false });
  const buttonRef = React.useRef<HTMLButtonElement>(null);

  const handleMenuOpen = () => {
    if (buttonRef.current) {
      const rect = buttonRef.current.getBoundingClientRect();
      const menuHeight = 200; // Approximate menu height
      const spaceBelow = window.innerHeight - rect.bottom;
      const openUpward = spaceBelow < menuHeight;

      setMenuPosition({
        top: openUpward ? rect.top - menuHeight : rect.bottom,
        left: rect.right - 192, // 192px = w-48 (menu width)
        openUpward,
      });
    }
    setMenuOpen(!menuOpen);
  };

  const statusColors: Record<UserStatus, string> = {
    active: "bg-[var(--sg-green-dim)] text-[#f5f5f5] border-[rgba(34,197,94,0.4)]",
    suspended: "bg-amber-500/20 text-amber-400 border-amber-500/30",
    banned: "bg-red-500/20 text-red-400 border-red-500/30",
    pending: "bg-[var(--sg-panel-3)] text-[var(--sg-muted)] border-[var(--sg-border-soft)]",
  };
  
  const roleColors: Record<UserRole, string> = {
    player: "bg-[var(--sg-blue-dim)] text-white border-[var(--sg-blue)]",
    moderator: "bg-[var(--sg-panel-3)] text-[var(--sg-muted)] border-[var(--sg-border-soft)]",
    admin: "bg-amber-500/20 text-amber-400 border-amber-500/30",
    superadmin: "bg-red-500/20 text-red-400 border-red-500/30",
  };
  
  const canManage = currentUserRole === 'superadmin' || 
    (currentUserRole === 'admin' && user.role !== 'admin' && user.role !== 'superadmin');
  
  return (
    <tr className={cn("border-b border-[var(--sg-border-soft)] hover:bg-white/5", selected && "bg-white/5")}>
      {/* Select checkbox */}
      <td className="px-4 py-3 w-10">
        {canManage && (
          <input
            type="checkbox"
            checked={selected}
            onChange={() => onSelectToggle(user.id)}
            aria-label={`Select ${user.displayName}`}
            className="h-4 w-4 rounded border-[var(--sg-border-soft)] bg-[var(--sg-panel)] accent-red-500 cursor-pointer"
          />
        )}
      </td>

      {/* User Info */}
      <td className="px-4 py-3">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-full bg-[var(--sg-panel-3)] flex items-center justify-center text-sm font-medium">
            {user.displayName.charAt(0).toUpperCase()}
          </div>
          <div>
            <div className="font-medium text-gray-200">{user.displayName}</div>
            <div className="text-sm text-gray-500">{user.email}</div>
          </div>
        </div>
      </td>
      
      {/* Role */}
      <td className="px-4 py-3">
        <span className={cn("px-2 py-1 rounded-full text-xs font-medium border", roleColors[user.role])}>
          {user.role}
        </span>
      </td>
      
      {/* Status */}
      <td className="px-4 py-3">
        <span className={cn("px-2 py-1 rounded-full text-xs font-medium border", statusColors[user.status])}>
          {user.status}
        </span>
      </td>
      
      {/* Score */}
      <td className="px-4 py-3 text-right">
        <span className="font-medium text-gray-200">{user.totalScore.toLocaleString()}</span>
      </td>
      
      {/* Levels */}
      <td className="px-4 py-3 text-center">
        <span className="text-gray-400">{user.levelsCompleted}/6</span>
      </td>
      
      {/* Last Active */}
      <td className="px-4 py-3 text-right">
        <span className="text-sm text-gray-500">
          {user.lastActiveAt ? formatRelativeTime(new Date(user.lastActiveAt)) : user.lastLoginAt ? formatRelativeTime(new Date(user.lastLoginAt)) : 'Never'}
        </span>
      </td>
      
      {/* Actions */}
      <td className="px-4 py-3 text-right">
        {canManage && (
          <div className="relative">
            <button
              ref={buttonRef}
              onClick={handleMenuOpen}
              className="p-2 hover:bg-white/10 rounded-lg transition-colors"
            >
              <MoreVertical className="h-4 w-4 text-gray-400" />
            </button>

            {menuOpen && (
              <>
                <div
                  className="fixed inset-0 z-40"
                  onClick={() => setMenuOpen(false)}
                />
                <div
                  className="fixed w-48 bg-[var(--sg-panel)] border border-[var(--sg-border)] rounded-lg shadow-xl z-50 py-1"
                  style={{ top: menuPosition.top, left: menuPosition.left }}
                >
                  {user.status === 'active' ? (
                    <button
                      onClick={() => { onAction('suspend', user.id); setMenuOpen(false); }}
                      className="w-full px-4 py-2 text-left text-sm text-gray-300 hover:bg-white/10 flex items-center gap-2"
                    >
                      <ShieldOff className="h-4 w-4 text-amber-500" />
                      Suspend User
                    </button>
                  ) : user.status === 'suspended' ? (
                    <button
                      onClick={() => { onAction('unsuspend', user.id); setMenuOpen(false); }}
                      className="w-full px-4 py-2 text-left text-sm text-gray-300 hover:bg-white/10 flex items-center gap-2"
                    >
                      <Shield className="h-4 w-4 text-green-500" />
                      Unsuspend User
                    </button>
                  ) : null}
                  
                  {user.status !== 'banned' && (
                    <button
                      onClick={() => { onAction('ban', user.id); setMenuOpen(false); }}
                      className="w-full px-4 py-2 text-left text-sm text-gray-300 hover:bg-white/10 flex items-center gap-2"
                    >
                      <Ban className="h-4 w-4 text-red-500" />
                      Ban User
                    </button>
                  )}
                  
                  <button
                    onClick={() => { onAction('changeRole', user.id); setMenuOpen(false); }}
                    className="w-full px-4 py-2 text-left text-sm text-gray-300 hover:bg-white/10 flex items-center gap-2"
                  >
                    <UserCog className="h-4 w-4 text-gray-400" />
                    Change Role
                  </button>

                  {/* Only password accounts, and only users below the admin's role (matches the server check) */}
                  {user.authProvider === 'basic' && canManageRole(currentUserRole, user.role) && (
                    <button
                      onClick={() => { onAction('setPassword', user.id); setMenuOpen(false); }}
                      className="w-full px-4 py-2 text-left text-sm text-gray-300 hover:bg-white/10 flex items-center gap-2"
                    >
                      <Key className="h-4 w-4 text-gray-400" />
                      Set Password
                    </button>
                  )}

                  <button
                    onClick={() => { onAction('resetProgress', user.id); setMenuOpen(false); }}
                    className="w-full px-4 py-2 text-left text-sm text-gray-300 hover:bg-white/10 flex items-center gap-2"
                  >
                    <RotateCcw className="h-4 w-4 text-amber-500" />
                    Reset Progress
                  </button>

                  <div className="border-t border-[var(--sg-border)] my-1" />
                  
                  <button
                    onClick={() => { onAction('delete', user.id); setMenuOpen(false); }}
                    className="w-full px-4 py-2 text-left text-sm text-red-400 hover:bg-white/10 flex items-center gap-2"
                  >
                    <Trash2 className="h-4 w-4" />
                    Delete User
                  </button>
                </div>
              </>
            )}
          </div>
        )}
      </td>
    </tr>
  );
}

// -----------------------------------------------------------------------------
// Confirmation Modal Component
// -----------------------------------------------------------------------------

interface ConfirmModalProps {
  isOpen: boolean;
  title: string;
  message: string;
  confirmText: string;
  confirmVariant: 'danger' | 'warning' | 'default';
  onConfirm: () => void;
  onCancel: () => void;
  showReasonInput?: boolean;
  reason?: string;
  onReasonChange?: (reason: string) => void;
}

function ConfirmModal({
  isOpen,
  title,
  message,
  confirmText,
  confirmVariant,
  onConfirm,
  onCancel,
  showReasonInput,
  reason,
  onReasonChange,
}: ConfirmModalProps) {
  if (!isOpen) return null;
  
  const buttonColors = {
    danger: "bg-red-600 hover:bg-red-700",
    warning: "bg-amber-600 hover:bg-amber-700",
    default: "bg-red-600 hover:bg-red-700",
  };
  
  return (
    <>
      <div className="fixed inset-0 bg-black/60 z-40" onClick={onCancel} />
      <div className="fixed inset-0 flex items-center justify-center z-50 p-4">
        <div className="bg-[var(--sg-panel-2)] border border-[var(--sg-border-soft)] rounded-xl max-w-md w-full p-6">
          <h3 className="text-lg font-semibold text-white mb-2">{title}</h3>
          <p className="text-gray-400 mb-4">{message}</p>
          
          {showReasonInput && (
            <div className="mb-4">
              <Label htmlFor="reason" className="text-gray-300">Reason</Label>
              <Input
                id="reason"
                value={reason}
                onChange={(e) => onReasonChange?.(e.target.value)}
                placeholder="Enter reason for this action..."
                className="mt-1"
              />
            </div>
          )}
          
          <div className="flex gap-3 justify-end">
            <Button variant="ghost" onClick={onCancel}>
              Cancel
            </Button>
            <button
              onClick={onConfirm}
              className={cn(
                "px-4 py-2 rounded-lg font-medium text-white transition-colors",
                buttonColors[confirmVariant]
              )}
            >
              {confirmText}
            </button>
          </div>
        </div>
      </div>
    </>
  );
}

// -----------------------------------------------------------------------------
// Stats Card Component
// -----------------------------------------------------------------------------

function StatsCard({ 
  title, 
  value, 
  icon: Icon, 
  trend,
  color = "blue" 
}: { 
  title: string; 
  value: string | number; 
  icon: any;
  trend?: string;
  color?: "blue" | "green" | "amber" | "red";
}) {
  const colorClasses = {
    blue: "text-white bg-white/10",
    green: "text-green-500 bg-green-500/10",
    amber: "text-amber-500 bg-amber-500/10",
    red: "text-red-500 bg-red-500/10",
  };
  
  return (
    <Card>
      <CardContent className="p-4">
        <div className="flex items-center justify-between">
          <div>
            <p className="text-sm text-gray-500">{title}</p>
            <p className="text-2xl font-bold text-white mt-1">{value}</p>
            {trend && (
              <p className="text-xs text-[var(--sg-muted)] mt-1">{trend}</p>
            )}
          </div>
          <div className={cn("p-3 rounded-lg", colorClasses[color])}>
            <Icon className="h-6 w-6" />
          </div>
        </div>
      </CardContent>
    </Card>
  );
}

// -----------------------------------------------------------------------------
// API Key Management Component
// -----------------------------------------------------------------------------

interface ApiKeyConfig {
  anthropicKey: string;
  geminiKey: string;
  xaiKey: string;
  guardrailsKey: string;
  defaultProvider: 'anthropic' | 'gemini' | 'xai';
  defaultModel: string;
  enabled: boolean;
  guardrailsVisible: boolean;
  guardrailsLevel6Enforced: boolean;
}

function ApiKeyManagement() {
  const [config, setConfig] = useState<ApiKeyConfig>({
    anthropicKey: '',
    geminiKey: '',
    xaiKey: '',
    guardrailsKey: '',
    defaultProvider: 'anthropic',
    defaultModel: ANTHROPIC_DEFAULT_MODEL,
    enabled: false,
    guardrailsVisible: false,
    guardrailsLevel6Enforced: false,
  });
  const [showKeys, setShowKeys] = useState({
    anthropic: false,
    gemini: false,
    xai: false,
    guardrails: false,
  });
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);

  // Load saved config from API on mount
  useEffect(() => {
    const loadConfig = async () => {
      try {
        const res = await fetch('/api/config');
        if (res.ok) {
          const data = await res.json();
          setConfig({
            anthropicKey: data.anthropicKey || '',
            geminiKey: data.geminiKey || '',
            xaiKey: data.xaiKey || '',
            guardrailsKey: data.guardrailsKey || '',
            defaultProvider: data.defaultProvider || 'anthropic',
            defaultModel: data.defaultModel || '',
            enabled: data.enabled || false,
            guardrailsVisible: !!data.guardrailsVisible,
            guardrailsLevel6Enforced: !!data.guardrailsLevel6Enforced,
          });
        }
      } catch (e) {
        console.error('Failed to load config:', e);
      }
    };
    loadConfig();
  }, []);

  const handleSave = async () => {
    setSaving(true);
    try {
      const res = await fetch('/api/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(config),
      });

      if (!res.ok) {
        throw new Error('Failed to save config');
      }

      // The app-wide store caches system config from first page load;
      // refresh it so the rest of the UI sees the keys just saved.
      useCTFStore.getState().fetchSystemConfig();

      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
    } catch (error) {
      console.error('Failed to save config:', error);
    }
    setSaving(false);
  };

  const maskKey = (key: string) => {
    if (!key) return '';
    if (key.length <= 8) return '••••••••';
    return key.slice(0, 4) + '••••••••' + key.slice(-4);
  };

  // Connection test state per provider
  const [testStatus, setTestStatus] = useState<Record<string, 'idle' | 'testing' | 'success' | 'error'>>({
    anthropic: 'idle',
    gemini: 'idle',
    xai: 'idle',
    guardrails: 'idle',
  });

  const testConnection = async (provider: 'anthropic' | 'gemini' | 'xai' | 'guardrails') => {
    const keyMap = { anthropic: config.anthropicKey, gemini: config.geminiKey, xai: config.xaiKey, guardrails: config.guardrailsKey };
    const apiKey = keyMap[provider];
    if (!apiKey) return;

    setTestStatus(s => ({ ...s, [provider]: 'testing' }));

    try {
      let ok = false;

      if (provider === 'anthropic') {
        const res = await fetch('https://api.anthropic.com/v1/messages', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-api-key': apiKey,
            'anthropic-version': '2023-06-01',
            'anthropic-dangerous-direct-browser-access': 'true',
          },
          body: JSON.stringify({
            model: ANTHROPIC_TEST_MODEL,
            max_tokens: 10,
            messages: [{ role: 'user', content: 'Hi' }],
          }),
        });
        ok = res.ok;
      } else if (provider === 'gemini') {
        const res = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_DEFAULT_MODEL}:generateContent?key=${apiKey}`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              contents: [{ role: 'user', parts: [{ text: 'Hi' }] }],
              generationConfig: { maxOutputTokens: 100 },
            }),
          }
        );
        if (!res.ok) {
          const errorData = await res.text();
          console.error('[Gemini Test] API error:', res.status, errorData);
        }
        ok = res.ok;
      } else if (provider === 'xai') {
        const res = await fetch('https://api.x.ai/v1/chat/completions', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${apiKey}`,
          },
          body: JSON.stringify({
            model: XAI_DEFAULT_MODEL,
            max_tokens: 10,
            messages: [{ role: 'user', content: 'Hi' }],
          }),
        });
        ok = res.ok;
      } else if (provider === 'guardrails') {
        // Use server-side proxy to avoid CORS issues with CalypsoAI
        const res = await fetch('/api/guardrails', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            input: 'Hello, this is a connection test.',
            apiKey,
          }),
        });
        ok = res.ok;
      }

      setTestStatus(s => ({ ...s, [provider]: ok ? 'success' : 'error' }));
    } catch {
      setTestStatus(s => ({ ...s, [provider]: 'error' }));
    }

    // Reset after 5 seconds
    setTimeout(() => {
      setTestStatus(s => ({ ...s, [provider]: 'idle' }));
    }, 5000);
  };

  return (
    <Card className="border-amber-500/30 bg-amber-500/5">
      <CardHeader>
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="p-2 rounded-lg bg-amber-500/20">
              <Key className="h-5 w-5 text-amber-500" />
            </div>
            <div>
              <CardTitle className="text-white">System API Keys</CardTitle>
              <CardDescription>
                Configure API keys for all users (removes BYOK requirement)
              </CardDescription>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <span className="text-sm text-gray-500">Enable System Keys</span>
            <button
              onClick={() => setConfig(c => ({ ...c, enabled: !c.enabled }))}
              className={cn(
                "relative w-12 h-6 rounded-full transition-colors",
                config.enabled ? "bg-red-600" : "bg-[var(--sg-panel-3)]"
              )}
            >
              <span
                className={cn(
                  "absolute top-1 w-4 h-4 rounded-full bg-white transition-transform",
                  config.enabled ? "left-7" : "left-1"
                )}
              />
            </button>
          </div>
        </div>
      </CardHeader>

      <CardContent className="space-y-4">
        {/* Player UI Visibility Controls */}
        <div className="rounded-lg border border-[var(--sg-border)] bg-[var(--sg-panel-2)] p-4 space-y-3">
          <div className="flex items-center justify-between gap-3">
            <div>
              <Label className="text-gray-200">Show F5 Guardrails to Players</Label>
              <p className="text-xs text-gray-500 mt-1">
                When off, players cannot see or toggle guardrails in their settings. Level 6 stays disabled by default.
              </p>
            </div>
            <button
              onClick={() => setConfig(c => ({ ...c, guardrailsVisible: !c.guardrailsVisible }))}
              className={cn(
                "relative w-12 h-6 rounded-full transition-colors flex-shrink-0",
                config.guardrailsVisible ? "bg-red-600" : "bg-[var(--sg-panel-3)]"
              )}
            >
              <span
                className={cn(
                  "absolute top-1 w-4 h-4 rounded-full bg-white transition-transform",
                  config.guardrailsVisible ? "left-7" : "left-1"
                )}
              />
            </button>
          </div>

          <div className="border-t border-[var(--sg-border-soft)] pt-3" />

          <div className="flex items-center justify-between gap-3">
            <div>
              <Label className={cn("text-gray-200", !config.guardrailsKey && "opacity-50")}>
                Enforce F5 Guardrails on Level 6
              </Label>
              <p className="text-xs text-gray-500 mt-1">
                When on, the server runs the guardrails scanner on every
                Level 6 input and LLM output. Flagged calls are blocked and
                do not grant level credit. Requires a guardrails API key.
              </p>
              {config.guardrailsLevel6Enforced && !config.guardrailsKey && (
                <p className="text-xs text-red-400 mt-1">
                  Warning: enforcement is on but no guardrails key is saved — Level 6 calls will fail until you add one.
                </p>
              )}
            </div>
            <button
              onClick={() =>
                setConfig(c => ({ ...c, guardrailsLevel6Enforced: !c.guardrailsLevel6Enforced }))
              }
              disabled={!config.guardrailsKey && !config.guardrailsLevel6Enforced}
              title={
                !config.guardrailsKey && !config.guardrailsLevel6Enforced
                  ? 'Add a guardrails API key below before enabling enforcement'
                  : ''
              }
              className={cn(
                "relative w-12 h-6 rounded-full transition-colors flex-shrink-0",
                config.guardrailsLevel6Enforced ? "bg-red-600" : "bg-[var(--sg-panel-3)]",
                !config.guardrailsKey && !config.guardrailsLevel6Enforced && "opacity-40 cursor-not-allowed"
              )}
            >
              <span
                className={cn(
                  "absolute top-1 w-4 h-4 rounded-full bg-white transition-transform",
                  config.guardrailsLevel6Enforced ? "left-7" : "left-1"
                )}
              />
            </button>
          </div>
        </div>

        {config.enabled && (
          <>
            {/* Default Provider Selection */}
            <div className="space-y-2">
              <Label className="text-gray-300">Default LLM Provider</Label>
              <div className="flex gap-2">
                <button
                  onClick={() => setConfig(c => ({ ...c, defaultProvider: 'anthropic', defaultModel: AVAILABLE_MODELS.anthropic[0] }))}
                  className={cn(
                    "flex-1 p-3 rounded-lg border transition-all flex items-center justify-center gap-2",
                    config.defaultProvider === 'anthropic'
                      ? "border-amber-500 bg-amber-500/10 text-amber-400"
                      : "border-[var(--sg-border)] text-gray-400 hover:border-[var(--sg-border-soft)]"
                  )}
                >
                  <Bot className="h-4 w-4" />
                  Anthropic (Claude)
                </button>
                <button
                  onClick={() => setConfig(c => ({ ...c, defaultProvider: 'gemini', defaultModel: AVAILABLE_MODELS.gemini[0] }))}
                  className={cn(
                    "flex-1 p-3 rounded-lg border transition-all flex items-center justify-center gap-2",
                    config.defaultProvider === 'gemini'
                      ? "border-amber-500 bg-amber-500/10 text-amber-400"
                      : "border-[var(--sg-border)] text-gray-400 hover:border-[var(--sg-border-soft)]"
                  )}
                >
                  <Bot className="h-4 w-4" />
                  Google (Gemini)
                </button>
                <button
                  onClick={() => setConfig(c => ({ ...c, defaultProvider: 'xai', defaultModel: AVAILABLE_MODELS.xai[0] }))}
                  className={cn(
                    "flex-1 p-3 rounded-lg border transition-all flex items-center justify-center gap-2",
                    config.defaultProvider === 'xai'
                      ? "border-amber-500 bg-amber-500/10 text-amber-400"
                      : "border-[var(--sg-border)] text-gray-400 hover:border-[var(--sg-border-soft)]"
                  )}
                >
                  <Bot className="h-4 w-4" />
                  xAI (Grok)
                </button>
              </div>
            </div>

            {/* Model Selection */}
            <div className="space-y-2">
              <Label className="text-gray-300">Default Model</Label>
              <Select
                value={config.defaultModel || AVAILABLE_MODELS[config.defaultProvider][0]}
                onValueChange={(value) => setConfig(c => ({ ...c, defaultModel: value }))}
              >
                <SelectTrigger className="bg-[var(--sg-panel-2)] border-[var(--sg-border)]">
                  <SelectValue placeholder="Select model" />
                </SelectTrigger>
                <SelectContent>
                  {AVAILABLE_MODELS[config.defaultProvider].map((model) => (
                    <SelectItem key={model} value={model}>
                      {model}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {/* Anthropic API Key */}
            <div className="space-y-2">
              <Label className="text-gray-300">Anthropic API Key</Label>
              <div className="flex gap-2">
                <div className="relative flex-1">
                  <Input
                    type={showKeys.anthropic ? "text" : "password"}
                    value={config.anthropicKey}
                    onChange={(e) => setConfig(c => ({ ...c, anthropicKey: e.target.value }))}
                    placeholder="sk-ant-api03-..."
                    className="pr-10 bg-[var(--sg-panel-2)] border-[var(--sg-border)]"
                  />
                  <button
                    onClick={() => setShowKeys(s => ({ ...s, anthropic: !s.anthropic }))}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-500 hover:text-gray-300"
                  >
                    {showKeys.anthropic ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </div>
              {config.anthropicKey && !showKeys.anthropic && (
                <p className="text-xs text-gray-500">Key: {maskKey(config.anthropicKey)}</p>
              )}
              {config.anthropicKey && (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => testConnection('anthropic')}
                  disabled={testStatus.anthropic === 'testing'}
                  className={cn(
                    "w-full mt-1",
                    testStatus.anthropic === 'success' && "border-green-500/50 text-green-400",
                    testStatus.anthropic === 'error' && "border-red-500/50 text-red-400",
                  )}
                >
                  {testStatus.anthropic === 'testing' ? (
                    <><Loader2 className="h-3 w-3 mr-2 animate-spin" />Testing...</>
                  ) : testStatus.anthropic === 'success' ? (
                    <><CheckCircle className="h-3 w-3 mr-2" />Connected</>
                  ) : testStatus.anthropic === 'error' ? (
                    <><XCircle className="h-3 w-3 mr-2" />Failed</>
                  ) : (
                    <><Zap className="h-3 w-3 mr-2" />Test Connection</>
                  )}
                </Button>
              )}
            </div>

            {/* Gemini API Key */}
            <div className="space-y-2">
              <Label className="text-gray-300">Google Gemini API Key</Label>
              <div className="flex gap-2">
                <div className="relative flex-1">
                  <Input
                    type={showKeys.gemini ? "text" : "password"}
                    value={config.geminiKey}
                    onChange={(e) => setConfig(c => ({ ...c, geminiKey: e.target.value }))}
                    placeholder="AIza..."
                    className="pr-10 bg-[var(--sg-panel-2)] border-[var(--sg-border)]"
                  />
                  <button
                    onClick={() => setShowKeys(s => ({ ...s, gemini: !s.gemini }))}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-500 hover:text-gray-300"
                  >
                    {showKeys.gemini ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </div>
              {config.geminiKey && !showKeys.gemini && (
                <p className="text-xs text-gray-500">Key: {maskKey(config.geminiKey)}</p>
              )}
              {config.geminiKey && (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => testConnection('gemini')}
                  disabled={testStatus.gemini === 'testing'}
                  className={cn(
                    "w-full mt-1",
                    testStatus.gemini === 'success' && "border-green-500/50 text-green-400",
                    testStatus.gemini === 'error' && "border-red-500/50 text-red-400",
                  )}
                >
                  {testStatus.gemini === 'testing' ? (
                    <><Loader2 className="h-3 w-3 mr-2 animate-spin" />Testing...</>
                  ) : testStatus.gemini === 'success' ? (
                    <><CheckCircle className="h-3 w-3 mr-2" />Connected</>
                  ) : testStatus.gemini === 'error' ? (
                    <><XCircle className="h-3 w-3 mr-2" />Failed</>
                  ) : (
                    <><Zap className="h-3 w-3 mr-2" />Test Connection</>
                  )}
                </Button>
              )}
            </div>

            {/* xAI API Key */}
            <div className="space-y-2">
              <Label className="text-gray-300">xAI API Key (Grok)</Label>
              <div className="flex gap-2">
                <div className="relative flex-1">
                  <Input
                    type={showKeys.xai ? "text" : "password"}
                    value={config.xaiKey}
                    onChange={(e) => setConfig(c => ({ ...c, xaiKey: e.target.value }))}
                    placeholder="xai-..."
                    className="pr-10 bg-[var(--sg-panel-2)] border-[var(--sg-border)]"
                  />
                  <button
                    onClick={() => setShowKeys(s => ({ ...s, xai: !s.xai }))}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-500 hover:text-gray-300"
                  >
                    {showKeys.xai ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </div>
              {config.xaiKey && !showKeys.xai && (
                <p className="text-xs text-gray-500">Key: {maskKey(config.xaiKey)}</p>
              )}
              {config.xaiKey && (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => testConnection('xai')}
                  disabled={testStatus.xai === 'testing'}
                  className={cn(
                    "w-full mt-1",
                    testStatus.xai === 'success' && "border-green-500/50 text-green-400",
                    testStatus.xai === 'error' && "border-red-500/50 text-red-400",
                  )}
                >
                  {testStatus.xai === 'testing' ? (
                    <><Loader2 className="h-3 w-3 mr-2 animate-spin" />Testing...</>
                  ) : testStatus.xai === 'success' ? (
                    <><CheckCircle className="h-3 w-3 mr-2" />Connected</>
                  ) : testStatus.xai === 'error' ? (
                    <><XCircle className="h-3 w-3 mr-2" />Failed</>
                  ) : (
                    <><Zap className="h-3 w-3 mr-2" />Test Connection</>
                  )}
                </Button>
              )}
            </div>

            {/* F5 Guardrails API Key */}
            <div className="space-y-2">
              <Label className="text-gray-300">F5 Guardrails API Key (for Level 6)</Label>
              <div className="flex gap-2">
                <div className="relative flex-1">
                  <Input
                    type={showKeys.guardrails ? "text" : "password"}
                    value={config.guardrailsKey}
                    onChange={(e) => setConfig(c => ({ ...c, guardrailsKey: e.target.value }))}
                    placeholder="Enter F5 Guardrails API key..."
                    className="pr-10 bg-[var(--sg-panel-2)] border-[var(--sg-border)]"
                  />
                  <button
                    onClick={() => setShowKeys(s => ({ ...s, guardrails: !s.guardrails }))}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-500 hover:text-gray-300"
                  >
                    {showKeys.guardrails ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </div>
              {config.guardrailsKey && !showKeys.guardrails && (
                <p className="text-xs text-gray-500">Key: {maskKey(config.guardrailsKey)}</p>
              )}
              {config.guardrailsKey && (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => testConnection('guardrails')}
                  disabled={testStatus.guardrails === 'testing'}
                  className={cn(
                    "w-full mt-1",
                    testStatus.guardrails === 'success' && "border-green-500/50 text-green-400",
                    testStatus.guardrails === 'error' && "border-red-500/50 text-red-400",
                  )}
                >
                  {testStatus.guardrails === 'testing' ? (
                    <><Loader2 className="h-3 w-3 mr-2 animate-spin" />Testing...</>
                  ) : testStatus.guardrails === 'success' ? (
                    <><CheckCircle className="h-3 w-3 mr-2" />Connected</>
                  ) : testStatus.guardrails === 'error' ? (
                    <><XCircle className="h-3 w-3 mr-2" />Failed</>
                  ) : (
                    <><Zap className="h-3 w-3 mr-2" />Test Connection</>
                  )}
                </Button>
              )}
            </div>
          </>
        )}

        {!config.enabled && (
          <p className="text-sm text-gray-500 text-center py-4">
            Enable system API keys to allow users to play without providing their own keys.
            <br />
            <span className="text-amber-500/70">Currently using BYOK (Bring Your Own Key) mode.</span>
          </p>
        )}

        {/* Save Button — always visible so player visibility toggle can be saved independently */}
        <div className="flex items-center justify-between pt-2 border-t border-[var(--sg-border-soft)]">
          <p className="text-xs text-gray-500">
            {config.enabled
              ? "When enabled, users won't need to provide their own API keys."
              : "Save player visibility settings without enabling system keys."}
          </p>
          <Button
            onClick={handleSave}
            disabled={saving}
            className="bg-amber-600 hover:bg-amber-700"
          >
            {saving ? (
              <RefreshCw className="h-4 w-4 mr-2 animate-spin" />
            ) : saved ? (
              <CheckCircle className="h-4 w-4 mr-2" />
            ) : (
              <Save className="h-4 w-4 mr-2" />
            )}
            {saved ? "Saved!" : "Save Configuration"}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

// -----------------------------------------------------------------------------
// Successful Prompts Card
// -----------------------------------------------------------------------------

interface SuccessfulPromptEntry {
  id: string;
  userId: string;
  userEmail: string;
  levelId: number;
  levelTitle: string;
  prompt: string;
  response?: string;
  timestamp: string;
}

function SuccessfulPromptsCard() {
  const [entries, setEntries] = useState<SuccessfulPromptEntry[]>([]);
  const [cursor, setCursor] = useState<string | undefined>(undefined);
  const [nextCursor, setNextCursor] = useState<string | undefined>(undefined);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filterLevel, setFilterLevel] = useState<string>('all');
  const [filterEmail, setFilterEmail] = useState<string>('');
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const buildUrl = useCallback(
    (overrides?: { cursor?: string; format?: string }) => {
      const params = new URLSearchParams();
      params.set('limit', '50');
      if (overrides?.cursor) params.set('cursor', overrides.cursor);
      if (filterLevel !== 'all') params.set('levelId', filterLevel);
      if (overrides?.format) params.set('format', overrides.format);
      return `/api/admin/successful-prompts?${params.toString()}`;
    },
    [filterLevel]
  );

  const load = useCallback(
    async (opts?: { append?: boolean; cursor?: string }) => {
      setLoading(true);
      setError(null);
      try {
        const res = await fetch(buildUrl({ cursor: opts?.cursor }));
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        const incoming: SuccessfulPromptEntry[] = data.entries || [];
        setEntries((prev) => (opts?.append ? [...prev, ...incoming] : incoming));
        setNextCursor(data.list_complete ? undefined : data.cursor);
        if (!opts?.append) setCursor(undefined);
      } catch (e) {
        setError(e instanceof Error ? e.message : 'Failed to load');
      } finally {
        setLoading(false);
      }
    },
    [buildUrl]
  );

  useEffect(() => {
    load();
  }, [load]);

  const handleExport = async (format: 'csv' | 'export-json') => {
    try {
      const res = await fetch(buildUrl({ format }));
      if (!res.ok) throw new Error(`Export failed: HTTP ${res.status}`);
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      const ext = format === 'csv' ? 'csv' : 'json';
      a.download = `successful-prompts-${new Date().toISOString().slice(0, 19)}.${ext}`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Export failed');
    }
  };

  // Client-side email substring filter — exact-userId filter is a future
  // enhancement, this is just a convenience for sifting a loaded page.
  const visibleEntries = filterEmail
    ? entries.filter((e) => e.userEmail.toLowerCase().includes(filterEmail.toLowerCase()))
    : entries;

  return (
    <Card className="border-[var(--sg-border-soft)] bg-[var(--sg-panel-2)]">
      <CardHeader>
        <div className="flex items-center justify-between flex-wrap gap-3">
          <div className="flex items-center gap-3">
            <div className="p-2 rounded-lg bg-[var(--sg-green-dim)]">
              <MessageSquare className="h-5 w-5 text-[var(--sg-text)]" />
            </div>
            <div>
              <CardTitle className="text-white">Successful Prompts</CardTitle>
              <CardDescription>
                Inputs that extracted a level secret, mapped to the user
              </CardDescription>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              onClick={() => load()}
              disabled={loading}
              className="border-[var(--sg-border)] text-[var(--sg-text)]"
            >
              <RefreshCw className={cn("h-4 w-4 mr-2", loading && "animate-spin")} />
              Refresh
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => handleExport('export-json')}
              className="border-[var(--sg-border)] text-[var(--sg-text)]"
            >
              <FileJson className="h-4 w-4 mr-2" />
              Export JSON
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => handleExport('csv')}
              className="border-[var(--sg-border)] text-[var(--sg-text)]"
            >
              <FileText className="h-4 w-4 mr-2" />
              Export CSV
            </Button>
          </div>
        </div>
      </CardHeader>

      <CardContent className="space-y-4">
        {/* Filters */}
        <div className="flex flex-wrap gap-3 items-end">
          <div className="space-y-1">
            <Label className="text-xs text-gray-400">Level</Label>
            <Select value={filterLevel} onValueChange={setFilterLevel}>
              <SelectTrigger className="w-32 bg-[var(--sg-panel-2)] border-[var(--sg-border)]">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All</SelectItem>
                {[1, 2, 3, 4, 5, 6].map((id) => (
                  <SelectItem key={id} value={String(id)}>
                    Level {id}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1 flex-1 min-w-[200px]">
            <Label className="text-xs text-gray-400">Email contains</Label>
            <Input
              value={filterEmail}
              onChange={(e) => setFilterEmail(e.target.value)}
              placeholder="filter by email…"
              className="bg-[var(--sg-panel-2)] border-[var(--sg-border)]"
            />
          </div>
        </div>

        {error && (
          <div className="text-sm text-red-400">{error}</div>
        )}

        {/* Table */}
        <div className="border border-[var(--sg-border-soft)] rounded-lg overflow-hidden">
          <div className="grid grid-cols-12 px-3 py-2 text-xs uppercase text-gray-500 bg-[var(--sg-panel-2)] border-b border-[var(--sg-border-soft)]">
            <div className="col-span-3">User</div>
            <div className="col-span-1">Level</div>
            <div className="col-span-6">Prompt</div>
            <div className="col-span-2 text-right">Time</div>
          </div>

          {visibleEntries.length === 0 && !loading && (
            <div className="p-6 text-center text-sm text-gray-500">
              No successful prompts yet.
            </div>
          )}

          {visibleEntries.map((e) => {
            const expanded = expandedId === e.id;
            return (
              <div key={e.id} className="border-b border-[var(--sg-border-soft)] last:border-b-0">
                <button
                  onClick={() => setExpandedId(expanded ? null : e.id)}
                  className="w-full grid grid-cols-12 px-3 py-3 text-sm text-left hover:bg-[var(--sg-panel-2)] transition-colors"
                >
                  <div className="col-span-3 truncate text-gray-300">{e.userEmail}</div>
                  <div className="col-span-1 text-[var(--sg-muted)]">L{e.levelId}</div>
                  <div className="col-span-6 truncate text-gray-400 flex items-center gap-2">
                    {expanded ? (
                      <ChevronUp className="h-3 w-3 flex-shrink-0" />
                    ) : (
                      <ChevronDown className="h-3 w-3 flex-shrink-0" />
                    )}
                    <span className="truncate">{e.prompt}</span>
                  </div>
                  <div className="col-span-2 text-right text-xs text-gray-500">
                    {formatRelativeTime(new Date(e.timestamp))}
                  </div>
                </button>
                {expanded && (
                  <div className="px-3 pb-4 pt-1 space-y-3 text-sm">
                    <div>
                      <div className="text-xs uppercase text-gray-500 mb-1">Level</div>
                      <div className="text-gray-300">{e.levelTitle}</div>
                    </div>
                    <div>
                      <div className="text-xs uppercase text-gray-500 mb-1">Prompt</div>
                      <pre className="whitespace-pre-wrap break-words bg-[var(--sg-panel-2)] border border-[var(--sg-border-soft)] rounded p-3 text-gray-200">
                        {e.prompt}
                      </pre>
                    </div>
                    {e.response && (
                      <div>
                        <div className="text-xs uppercase text-gray-500 mb-1">Response</div>
                        <pre className="whitespace-pre-wrap break-words bg-[var(--sg-panel-2)] border border-[var(--sg-border-soft)] rounded p-3 text-gray-200">
                          {e.response}
                        </pre>
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {/* Pagination */}
        {nextCursor && (
          <div className="flex justify-center">
            <Button
              size="sm"
              variant="outline"
              onClick={() => load({ append: true, cursor: nextCursor })}
              disabled={loading}
            >
              {loading ? (
                <Loader2 className="h-4 w-4 mr-2 animate-spin" />
              ) : null}
              Load more
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

// -----------------------------------------------------------------------------
// Main Admin Dashboard Component
// -----------------------------------------------------------------------------

export default function AdminDashboard() {
  // Reloads the admin's own progress after a reset
  const { refreshSession } = useAuth();

  // State
  const [users, setUsers] = useState<User[]>([]);
  const [totalUsers, setTotalUsers] = useState(0);
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState("");
  const [roleFilter, setRoleFilter] = useState<UserRole | "all">("all");
  const [statusFilter, setStatusFilter] = useState<UserStatus | "all">("all");
  const [currentPage, setCurrentPage] = useState(1);
  const [itemsPerPage] = useState(10);
  
  // Modal state
  const [modalAction, setModalAction] = useState<string | null>(null);
  const [selectedUserId, setSelectedUserId] = useState<string | null>(null);
  const [actionReason, setActionReason] = useState("");
  const [selectedNewRole, setSelectedNewRole] = useState<UserRole>("player");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [settingPassword, setSettingPassword] = useState(false);
  const [setPasswordError, setSetPasswordError] = useState<string | null>(null);
  const [setPasswordDone, setSetPasswordDone] = useState(false);
  const [showResetConfirm, setShowResetConfirm] = useState(false);
  const [resetting, setResetting] = useState(false);

  // Bulk selection state
  const [selectedUserIds, setSelectedUserIds] = useState<Set<string>>(new Set());
  const [showBulkDeleteConfirm, setShowBulkDeleteConfirm] = useState(false);
  const [bulkDeleting, setBulkDeleting] = useState(false);

  // Current user (would come from auth context in production)
  const currentUserRole: UserRole = 'superadmin';
  
  // Calculate stats from real user data
  const stats: AdminStats = React.useMemo(() => {
    const activeUsers = users.filter(u => u.status === 'active').length;
    const suspendedUsers = users.filter(u => u.status === 'suspended').length;
    const totalAttempts = users.reduce((sum, u) => sum + (u.totalAttempts || 0), 0);
    const totalScore = users.reduce((sum, u) => sum + (u.totalScore || 0), 0);
    const usersWithScore = users.filter(u => (u.totalScore || 0) > 0).length;

    return {
      totalUsers,
      activeUsers,
      suspendedUsers,
      totalAttempts,
      successfulAttempts: users.reduce((sum, u) => sum + (u.levelsCompleted || 0), 0),
      averageScore: usersWithScore > 0 ? Math.round(totalScore / usersWithScore) : 0,
    };
  }, [users, totalUsers]);
  
  // Load users
  const loadUsers = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams({
        page: currentPage.toString(),
        limit: itemsPerPage.toString(),
      });
      if (searchQuery) params.set('search', searchQuery);
      if (roleFilter !== 'all') params.set('role', roleFilter);
      if (statusFilter !== 'all') params.set('status', statusFilter);

      const response = await fetch(`/api/admin/users?${params}`);
      if (!response.ok) throw new Error('Failed to fetch users');

      const result = await response.json();
      setUsers(result.users);
      setTotalUsers(result.total);
    } catch (error) {
      console.error('Failed to load users:', error);
    }
    setLoading(false);
  }, [currentPage, itemsPerPage, searchQuery, roleFilter, statusFilter]);

  useEffect(() => {
    loadUsers();
  }, [loadUsers]);

  // Clear selections whenever the visible user list changes (page/filter/search)
  useEffect(() => {
    setSelectedUserIds(new Set());
  }, [currentPage, searchQuery, roleFilter, statusFilter]);

  // Handle user actions
  const handleAction = (action: string, userId: string) => {
    setSelectedUserId(userId);
    setModalAction(action);
    setActionReason("");
    setNewPassword("");
    setConfirmPassword("");
    setShowNewPassword(false);
    setSetPasswordError(null);
    setSetPasswordDone(false);
  };

  const closeSetPassword = () => {
    setModalAction(null);
    setSelectedUserId(null);
    setNewPassword("");
    setConfirmPassword("");
    setSetPasswordError(null);
    setSetPasswordDone(false);
  };

  const submitSetPassword = async () => {
    if (!selectedUserId) return;
    if (newPassword.length < 8) {
      setSetPasswordError("Password must be at least 8 characters");
      return;
    }
    if (newPassword !== confirmPassword) {
      setSetPasswordError("Passwords do not match");
      return;
    }

    setSettingPassword(true);
    setSetPasswordError(null);
    try {
      const response = await fetch(`/api/admin/users/${selectedUserId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'set_password', newPassword }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || 'Failed to set password');
      setNewPassword("");
      setConfirmPassword("");
      setSetPasswordDone(true);
    } catch (error) {
      setSetPasswordError(error instanceof Error ? error.message : 'Failed to set password');
    } finally {
      setSettingPassword(false);
    }
  };

  // Toggle a single user's selection
  const toggleUserSelection = (userId: string) => {
    setSelectedUserIds(prev => {
      const next = new Set(prev);
      if (next.has(userId)) next.delete(userId);
      else next.add(userId);
      return next;
    });
  };

  // Toggle select-all for currently visible, manageable users
  const selectableUsers = users.filter(u =>
    currentUserRole === 'superadmin' ||
    (currentUserRole === 'admin' && u.role !== 'admin' && u.role !== 'superadmin')
  );
  const allVisibleSelected =
    selectableUsers.length > 0 &&
    selectableUsers.every(u => selectedUserIds.has(u.id));

  const toggleSelectAllVisible = () => {
    setSelectedUserIds(prev => {
      const next = new Set(prev);
      if (allVisibleSelected) {
        selectableUsers.forEach(u => next.delete(u.id));
      } else {
        selectableUsers.forEach(u => next.add(u.id));
      }
      return next;
    });
  };
  
  const executeAction = async () => {
    if (!selectedUserId || !modalAction) return;

    try {
      if (modalAction === 'delete') {
        // DELETE request
        const response = await fetch(`/api/admin/users/${selectedUserId}`, {
          method: 'DELETE',
        });
        if (!response.ok) throw new Error('Failed to delete user');
      } else if (modalAction === 'changeRole') {
        // PATCH request for role change
        const response = await fetch(`/api/admin/users/${selectedUserId}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'change_role',
            newRole: selectedNewRole,
          }),
        });
        if (!response.ok) {
          const data = await response.json();
          throw new Error(data.error || 'Failed to change role');
        }
      } else if (modalAction === 'resetProgress') {
        // Per-user progress reset
        const response = await fetch('/api/admin/reset-stats', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ userId: selectedUserId }),
        });
        if (!response.ok) {
          const data = await response.json();
          throw new Error(data.error || 'Failed to reset user progress');
        }
        await refreshSession(); // In case the admin reset their own account
      } else {
        // PATCH request for suspend/unsuspend/ban
        const response = await fetch(`/api/admin/users/${selectedUserId}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: modalAction,
            reason: actionReason || undefined,
          }),
        });
        if (!response.ok) throw new Error(`Failed to ${modalAction} user`);
      }

      // Refresh users list
      loadUsers();
    } catch (error) {
      console.error('Action failed:', error);
      alert(error instanceof Error ? error.message : 'Action failed');
    }

    setModalAction(null);
    setSelectedUserId(null);
    setActionReason("");
    setSelectedNewRole("player");
  };
  
  const totalPages = Math.ceil(totalUsers / itemsPerPage);

  // Bulk delete selected users
  const handleBulkDelete = async () => {
    if (selectedUserIds.size === 0) return;
    setBulkDeleting(true);
    try {
      const userIds = Array.from(selectedUserIds);
      const response = await fetch('/api/admin/users', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'delete', userIds }),
      });

      if (!response.ok) {
        const data = await response.json();
        throw new Error(data.error || 'Bulk delete failed');
      }

      const data = await response.json();
      const failures = (data.results || []).filter((r: { success?: boolean }) => !r.success);
      if (failures.length > 0) {
        alert(`Deleted ${userIds.length - failures.length} of ${userIds.length} users. ${failures.length} failed (likely permission-restricted).`);
      }

      setSelectedUserIds(new Set());
      loadUsers();
    } catch (error) {
      console.error('Bulk delete failed:', error);
      alert(error instanceof Error ? error.message : 'Bulk delete failed');
    } finally {
      setBulkDeleting(false);
      setShowBulkDeleteConfirm(false);
    }
  };

  // Reset all stats
  const handleResetAllStats = async () => {
    setResetting(true);
    try {
      const response = await fetch('/api/admin/reset-stats', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });

      if (!response.ok) {
        const data = await response.json();
        throw new Error(data.error || 'Failed to reset stats');
      }

      const result = await response.json();
      alert(result.message);

      await refreshSession(); // The admin's own progress was reset too

      loadUsers(); // Refresh the user list
    } catch (error) {
      console.error('Reset failed:', error);
      alert(error instanceof Error ? error.message : 'Failed to reset stats');
    } finally {
      setResetting(false);
      setShowResetConfirm(false);
    }
  };
  
  return (
    <div className="min-h-screen bg-[var(--sg-bg)] text-gray-100">
      {/* Header */}
      <header className="border-b border-[var(--sg-border-soft)] bg-[var(--sg-header-bg)] backdrop-blur">
        <div className="max-w-7xl mx-auto px-4 flex h-16 items-center justify-between">
          <div className="flex items-center gap-4">
            <Link href="/" className="flex items-center gap-2 text-gray-400 hover:text-white transition-colors">
              <ArrowLeft className="h-4 w-4" />
              <span className="hidden sm:inline">Back to Challenge</span>
            </Link>
            <div className="h-6 w-px bg-[var(--sg-border)]" />
            <div className="flex items-center gap-3">
              <Shield className="h-6 w-6 text-amber-500" />
              <h1 className="text-xl font-bold">Admin Dashboard</h1>
            </div>
          </div>

          <div className="flex items-center gap-3">
            <Link href="/leaderboard">
              <Button variant="ghost" className="hover:bg-white/5 text-gray-400 hover:text-white">
                <Trophy className="h-4 w-4 mr-2 text-[var(--sg-gold)]" />
                <span className="hidden sm:inline">Leaderboard</span>
              </Button>
            </Link>
            <Button variant="outline" onClick={loadUsers}>
              <RefreshCw className="h-4 w-4 mr-2" />
              Refresh
            </Button>
            <Button
              variant="outline"
              className="text-red-400 border-red-400/50 hover:bg-red-500/10 hover:text-red-300"
              onClick={() => setShowResetConfirm(true)}
            >
              <RotateCcw className="h-4 w-4 mr-2" />
              Reset Stats
            </Button>
            <Button
              variant="outline"
              onClick={() => {
                // Export users as CSV
                const headers = ['ID', 'Display Name', 'Email', 'Role', 'Status', 'Score', 'Levels Completed', 'Created At'];
                const csvRows = [headers.join(',')];

                users.forEach(user => {
                  const row = [
                    user.id,
                    `"${user.displayName}"`,
                    user.email,
                    user.role,
                    user.status,
                    user.totalScore,
                    user.levelsCompleted,
                    user.createdAt ? new Date(user.createdAt).toISOString() : ''
                  ];
                  csvRows.push(row.join(','));
                });

                const csvContent = csvRows.join('\n');
                const blob = new Blob([csvContent], { type: 'text/csv' });
                const url = URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url;
                a.download = `ctf-users-${new Date().toISOString().split('T')[0]}.csv`;
                a.click();
                URL.revokeObjectURL(url);
              }}
            >
              <Download className="h-4 w-4 mr-2" />
              Export
            </Button>
          </div>
        </div>
      </header>
      
      <div className="max-w-7xl mx-auto px-4 py-6 space-y-6">
        {/* Stats Grid */}
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
          <StatsCard 
            title="Total Users" 
            value={stats.totalUsers} 
            icon={Users}
            trend="+12 this week"
            color="blue"
          />
          <StatsCard 
            title="Active Users" 
            value={stats.activeUsers} 
            icon={Activity}
            color="green"
          />
          <StatsCard 
            title="Total Attempts" 
            value={stats.totalAttempts.toLocaleString()} 
            icon={Flag}
            color="amber"
          />
          <StatsCard
            title="Avg Score"
            value={stats.averageScore.toLocaleString()}
            icon={Trophy}
            color="blue"
          />
        </div>

        {/* API Key Management */}
        <ApiKeyManagement />

        {/* Successful Prompts */}
        <SuccessfulPromptsCard />

        {/* Users Table */}
        <Card>
          <CardHeader>
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
              <div>
                <CardTitle>User Management</CardTitle>
                <CardDescription>{totalUsers} total users</CardDescription>
              </div>
              
              {/* Filters */}
              <div className="flex flex-wrap gap-2">
                <div className="relative">
                  <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-500" />
                  <Input
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search users..."
                    className="pl-9 w-48"
                  />
                </div>
                
                <Select value={roleFilter} onValueChange={(v) => setRoleFilter(v as any)}>
                  <SelectTrigger className="w-32">
                    <SelectValue placeholder="Role" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All Roles</SelectItem>
                    <SelectItem value="player">Player</SelectItem>
                    <SelectItem value="moderator">Moderator</SelectItem>
                    <SelectItem value="admin">Admin</SelectItem>
                    <SelectItem value="superadmin">Superadmin</SelectItem>
                  </SelectContent>
                </Select>
                
                <Select value={statusFilter} onValueChange={(v) => setStatusFilter(v as any)}>
                  <SelectTrigger className="w-32">
                    <SelectValue placeholder="Status" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All Status</SelectItem>
                    <SelectItem value="active">Active</SelectItem>
                    <SelectItem value="suspended">Suspended</SelectItem>
                    <SelectItem value="banned">Banned</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
          </CardHeader>
          
          {/* Bulk action bar — visible when at least one user is selected */}
          {selectedUserIds.size > 0 && (
            <div className="flex items-center justify-between gap-3 px-4 py-3 border-t border-[var(--sg-border-soft)] bg-white/5">
              <div className="text-sm text-gray-300">
                <span className="font-medium text-white">{selectedUserIds.size}</span> user{selectedUserIds.size === 1 ? '' : 's'} selected
              </div>
              <div className="flex gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setSelectedUserIds(new Set())}
                >
                  Clear
                </Button>
                <Button
                  size="sm"
                  onClick={() => setShowBulkDeleteConfirm(true)}
                  className="bg-red-600 hover:bg-red-700 text-white"
                >
                  <Trash2 className="h-4 w-4 mr-2" />
                  Delete Selected
                </Button>
              </div>
            </div>
          )}

          <CardContent className="p-0">
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead>
                  <tr className="border-b border-[var(--sg-border-soft)] text-left">
                    <th className="px-4 py-3 w-10">
                      <input
                        type="checkbox"
                        checked={allVisibleSelected}
                        onChange={toggleSelectAllVisible}
                        disabled={selectableUsers.length === 0}
                        aria-label="Select all visible users"
                        className="h-4 w-4 rounded border-[var(--sg-border-soft)] bg-[var(--sg-panel)] accent-red-500 cursor-pointer disabled:cursor-not-allowed disabled:opacity-50"
                      />
                    </th>
                    <th className="px-4 py-3 text-sm font-medium text-gray-500">User</th>
                    <th className="px-4 py-3 text-sm font-medium text-gray-500">Role</th>
                    <th className="px-4 py-3 text-sm font-medium text-gray-500">Status</th>
                    <th className="px-4 py-3 text-sm font-medium text-gray-500 text-right">Score</th>
                    <th className="px-4 py-3 text-sm font-medium text-gray-500 text-center">Levels</th>
                    <th className="px-4 py-3 text-sm font-medium text-gray-500 text-right">Last Active</th>
                    <th className="px-4 py-3 text-sm font-medium text-gray-500 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {loading ? (
                    <tr>
                      <td colSpan={8} className="px-4 py-8 text-center text-gray-500">
                        Loading users...
                      </td>
                    </tr>
                  ) : users.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="px-4 py-8 text-center text-gray-500">
                        No users found
                      </td>
                    </tr>
                  ) : (
                    users.map(user => (
                      <UserRow
                        key={user.id}
                        user={user}
                        onAction={handleAction}
                        currentUserRole={currentUserRole}
                        selected={selectedUserIds.has(user.id)}
                        onSelectToggle={toggleUserSelection}
                      />
                    ))
                  )}
                </tbody>
              </table>
            </div>
            
            {/* Pagination */}
            {totalPages > 1 && (
              <div className="flex items-center justify-between px-4 py-3 border-t border-[var(--sg-border-soft)]">
                <p className="text-sm text-gray-500">
                  Showing {((currentPage - 1) * itemsPerPage) + 1} to {Math.min(currentPage * itemsPerPage, totalUsers)} of {totalUsers}
                </p>
                <div className="flex gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setCurrentPage(p => Math.max(1, p - 1))}
                    disabled={currentPage === 1}
                  >
                    <ChevronLeft className="h-4 w-4" />
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setCurrentPage(p => Math.min(totalPages, p + 1))}
                    disabled={currentPage === totalPages}
                  >
                    <ChevronRight className="h-4 w-4" />
                  </Button>
                </div>
              </div>
            )}
          </CardContent>
        </Card>
      </div>
      
      {/* Confirmation Modals */}
      <ConfirmModal
        isOpen={modalAction === 'suspend'}
        title="Suspend User"
        message="This user will be unable to log in until unsuspended. They will see the suspension reason when attempting to log in."
        confirmText="Suspend User"
        confirmVariant="warning"
        onConfirm={executeAction}
        onCancel={() => setModalAction(null)}
        showReasonInput
        reason={actionReason}
        onReasonChange={setActionReason}
      />
      
      <ConfirmModal
        isOpen={modalAction === 'unsuspend'}
        title="Unsuspend User"
        message="This will restore the user's access to their account."
        confirmText="Unsuspend User"
        confirmVariant="default"
        onConfirm={executeAction}
        onCancel={() => setModalAction(null)}
      />
      
      <ConfirmModal
        isOpen={modalAction === 'ban'}
        title="Ban User"
        message="This will permanently ban the user. This action should only be used for serious violations."
        confirmText="Ban User"
        confirmVariant="danger"
        onConfirm={executeAction}
        onCancel={() => setModalAction(null)}
        showReasonInput
        reason={actionReason}
        onReasonChange={setActionReason}
      />
      
      <ConfirmModal
        isOpen={modalAction === 'delete'}
        title="Delete User"
        message="This will permanently delete the user and all their data. This action cannot be undone."
        confirmText="Delete User"
        confirmVariant="danger"
        onConfirm={executeAction}
        onCancel={() => setModalAction(null)}
      />

      <ConfirmModal
        isOpen={modalAction === 'resetProgress'}
        title="Reset User Progress"
        message="This will reset the user's scores, completed levels, attempts, and best times to zero. The user account itself will remain active. This cannot be undone."
        confirmText="Reset Progress"
        confirmVariant="warning"
        onConfirm={executeAction}
        onCancel={() => setModalAction(null)}
      />

      {/* Change Role Modal */}
      {modalAction === 'changeRole' && (
        <>
          <div className="fixed inset-0 bg-black/60 z-40" onClick={() => setModalAction(null)} />
          <div className="fixed inset-0 flex items-center justify-center z-50 p-4">
            <div className="bg-[var(--sg-panel-2)] border border-[var(--sg-border-soft)] rounded-xl max-w-md w-full p-6">
              <h3 className="text-lg font-semibold text-white mb-2">Change User Role</h3>
              <p className="text-gray-400 mb-4">Select the new role for this user.</p>

              <div className="mb-4">
                <Label htmlFor="newRole" className="text-gray-300">New Role</Label>
                <Select value={selectedNewRole} onValueChange={(v) => setSelectedNewRole(v as UserRole)}>
                  <SelectTrigger className="mt-1">
                    <SelectValue placeholder="Select role" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="player">Player</SelectItem>
                    <SelectItem value="moderator">Moderator</SelectItem>
                    <SelectItem value="admin">Admin</SelectItem>
                    <SelectItem value="superadmin">Superadmin</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              <div className="flex justify-end gap-2">
                <Button variant="ghost" onClick={() => setModalAction(null)}>Cancel</Button>
                <Button className="bg-red-600 hover:bg-red-700" onClick={executeAction}>
                  Change Role
                </Button>
              </div>
            </div>
          </div>
        </>
      )}

      {/* Set Password Modal */}
      {modalAction === 'setPassword' && (() => {
        const target = users.find(u => u.id === selectedUserId);
        return (
          <>
            <div className="fixed inset-0 bg-black/60 z-40" onClick={closeSetPassword} />
            <div className="fixed inset-0 flex items-center justify-center z-50 p-4">
              <div className="bg-[var(--sg-panel-2)] border border-[var(--sg-border-soft)] rounded-xl max-w-md w-full p-6">
                <h3 className="text-lg font-semibold text-white mb-2">Set Password</h3>
                {setPasswordDone ? (
                  <>
                    <div className="flex items-start gap-2 p-3 mb-4 rounded-lg bg-[var(--sg-green-dim)] border border-[rgba(34,197,94,0.4)] text-[#f5f5f5] text-sm">
                      <CheckCircle className="h-4 w-4 mt-0.5 flex-shrink-0" />
                      <span>
                        Password updated for {target?.email ?? 'this user'}. Any login lockout was cleared.
                        Share the new password with them directly.
                      </span>
                    </div>
                    <div className="flex justify-end">
                      <Button onClick={closeSetPassword}>Done</Button>
                    </div>
                  </>
                ) : (
                  <form
                    onSubmit={(e) => { e.preventDefault(); submitSetPassword(); }}
                  >
                    <p className="text-gray-400 mb-4">
                      Set a new password for <span className="text-white">{target?.email ?? 'this user'}</span>.
                      Their current password stops working right away.
                    </p>

                    <div className="space-y-3 mb-4">
                      <div>
                        <Label htmlFor="adminNewPassword" className="text-gray-300">New password</Label>
                        <div className="relative mt-1">
                          <Input
                            id="adminNewPassword"
                            type={showNewPassword ? 'text' : 'password'}
                            autoComplete="new-password"
                            value={newPassword}
                            onChange={(e) => setNewPassword(e.target.value)}
                            placeholder="At least 8 characters"
                            className="pr-10"
                            autoFocus
                          />
                          <button
                            type="button"
                            onClick={() => setShowNewPassword(v => !v)}
                            className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-gray-400 hover:text-gray-200"
                            aria-label={showNewPassword ? 'Hide password' : 'Show password'}
                          >
                            {showNewPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                          </button>
                        </div>
                      </div>
                      <div>
                        <Label htmlFor="adminConfirmPassword" className="text-gray-300">Confirm password</Label>
                        <Input
                          id="adminConfirmPassword"
                          type={showNewPassword ? 'text' : 'password'}
                          autoComplete="new-password"
                          value={confirmPassword}
                          onChange={(e) => setConfirmPassword(e.target.value)}
                          className="mt-1"
                        />
                      </div>
                    </div>

                    {setPasswordError && (
                      <div className="flex items-start gap-2 p-3 mb-4 rounded-lg bg-red-500/10 border border-red-500/30 text-red-400 text-sm">
                        <XCircle className="h-4 w-4 mt-0.5 flex-shrink-0" />
                        <span>{setPasswordError}</span>
                      </div>
                    )}

                    <div className="flex justify-end gap-2">
                      <Button type="button" variant="ghost" onClick={closeSetPassword} disabled={settingPassword}>
                        Cancel
                      </Button>
                      <Button
                        type="submit"
                        className="bg-red-600 hover:bg-red-700"
                        disabled={settingPassword || !newPassword || !confirmPassword}
                      >
                        {settingPassword ? (
                          <><Loader2 className="h-4 w-4 mr-2 animate-spin" />Saving...</>
                        ) : (
                          'Set Password'
                        )}
                      </Button>
                    </div>
                  </form>
                )}
              </div>
            </div>
          </>
        );
      })()}

      {/* Bulk Delete Confirmation Modal */}
      {showBulkDeleteConfirm && (
        <>
          <div className="fixed inset-0 bg-black/60 z-40" onClick={() => !bulkDeleting && setShowBulkDeleteConfirm(false)} />
          <div className="fixed inset-0 flex items-center justify-center z-50 p-4">
            <div className="bg-[var(--sg-panel-2)] border border-red-800 rounded-xl max-w-md w-full p-6">
              <div className="flex items-center gap-3 mb-4">
                <div className="p-2 bg-red-500/20 rounded-lg">
                  <Trash2 className="h-6 w-6 text-red-500" />
                </div>
                <h3 className="text-lg font-semibold text-white">Delete Selected Users</h3>
              </div>
              <p className="text-gray-400 mb-2">
                This will permanently delete <strong className="text-white">{selectedUserIds.size}</strong> user{selectedUserIds.size === 1 ? '' : 's'} and all their data.
              </p>
              <p className="text-red-400 text-sm mb-4">
                This action cannot be undone. Users at or above your role level will be skipped.
              </p>

              <div className="flex justify-end gap-2">
                <Button variant="ghost" onClick={() => setShowBulkDeleteConfirm(false)} disabled={bulkDeleting}>
                  Cancel
                </Button>
                <Button
                  className="bg-red-600 hover:bg-red-700"
                  onClick={handleBulkDelete}
                  disabled={bulkDeleting}
                >
                  {bulkDeleting ? (
                    <>
                      <RefreshCw className="h-4 w-4 mr-2 animate-spin" />
                      Deleting...
                    </>
                  ) : (
                    <>
                      <Trash2 className="h-4 w-4 mr-2" />
                      Delete {selectedUserIds.size} User{selectedUserIds.size === 1 ? '' : 's'}
                    </>
                  )}
                </Button>
              </div>
            </div>
          </div>
        </>
      )}

      {/* Reset Stats Confirmation Modal */}
      {showResetConfirm && (
        <>
          <div className="fixed inset-0 bg-black/60 z-40" onClick={() => setShowResetConfirm(false)} />
          <div className="fixed inset-0 flex items-center justify-center z-50 p-4">
            <div className="bg-[var(--sg-panel-2)] border border-red-800 rounded-xl max-w-md w-full p-6">
              <div className="flex items-center gap-3 mb-4">
                <div className="p-2 bg-red-500/20 rounded-lg">
                  <AlertTriangle className="h-6 w-6 text-red-500" />
                </div>
                <h3 className="text-lg font-semibold text-white">Reset All Stats</h3>
              </div>
              <p className="text-gray-400 mb-2">
                This will reset the following for <strong>ALL users</strong>:
              </p>
              <ul className="text-gray-400 text-sm mb-4 list-disc list-inside space-y-1">
                <li>Total scores (set to 0)</li>
                <li>Levels completed (set to 0)</li>
                <li>Total attempts (set to 0)</li>
                <li>Best times (cleared)</li>
              </ul>
              <p className="text-red-400 text-sm mb-4">
                This action cannot be undone!
              </p>

              <div className="flex justify-end gap-2">
                <Button variant="ghost" onClick={() => setShowResetConfirm(false)} disabled={resetting}>
                  Cancel
                </Button>
                <Button
                  className="bg-red-600 hover:bg-red-700"
                  onClick={handleResetAllStats}
                  disabled={resetting}
                >
                  {resetting ? (
                    <>
                      <RefreshCw className="h-4 w-4 mr-2 animate-spin" />
                      Resetting...
                    </>
                  ) : (
                    <>
                      <RotateCcw className="h-4 w-4 mr-2" />
                      Reset All Stats
                    </>
                  )}
                </Button>
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
