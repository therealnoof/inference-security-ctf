// =============================================================================
// Settings Panel Component
// =============================================================================
// This component allows users to configure their LLM provider, API keys,
// and F5 Guardrails settings. It's displayed as a slide-out panel from the
// right side of the screen.
//
// Key features:
// - LLM Provider selection (Anthropic, Gemini, xAI, Local)
// - API key input with show/hide toggle
// - Model selection dropdown
// - Temperature and max tokens controls
// - F5 Guardrails toggle and configuration
// - Connection testing
// =============================================================================

"use client";

import React, { useState } from "react";
import {
  X,
  Eye,
  EyeOff,
  Check,
  AlertCircle,
  Loader2,
  Settings,
  Shield,
  Bot,
  Key,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { 
  Label, 
  Select, 
  SelectContent, 
  SelectItem, 
  SelectTrigger, 
  SelectValue,
  Switch,
  Slider
} from "@/components/ui/form-components";
import { useCTFStore, useIsGuardrailsConfigured, getEffectiveGuardrailsConfig } from "@/lib/store";
import { AVAILABLE_MODELS, LLMProvider } from "@/types";
import { testConnection } from "@/lib/llm-service";
import { testGuardrailsConnection } from "@/lib/guardrails-service";
import { cn, maskApiKey } from "@/lib/utils";
import { useSession } from "@/lib/auth-context";

// -----------------------------------------------------------------------------
// Settings Panel Component
// -----------------------------------------------------------------------------

export function SettingsPanel() {
  // Get state and actions from our global store
  const {
    llmConfig,
    setLLMConfig,
    guardrailsConfig,
    setGuardrailsConfig,
    isSettingsOpen,
    setSettingsOpen,
    llmConnectionStatus,
    setLLMConnectionStatus,
    guardrailsConnectionStatus,
    setGuardrailsConnectionStatus,
  } = useCTFStore();

  // Get session for user info
  const { data: session } = useSession();
  const isGuardrailsConfigured = useIsGuardrailsConfigured();
  const isAdmin = session?.user?.role === 'admin' || session?.user?.role === 'superadmin';

  // Local state for UI
  const [showApiKey, setShowApiKey] = useState(false);
  const [showGuardrailsKey, setShowGuardrailsKey] = useState(false);

  // Check if admin has provided system-wide API keys
  const [adminKeysEnabled, setAdminKeysEnabled] = useState(false);
  const [adminProvider, setAdminProvider] = useState<string>('');
  const [adminModel, setAdminModel] = useState<string>('');
  const [guardrailsVisible, setGuardrailsVisible] = useState(false);
  const [guardrailsTestError, setGuardrailsTestError] = useState<string | null>(null);

  // Password change state
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showCurrentPassword, setShowCurrentPassword] = useState(false);
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [passwordChangeStatus, setPasswordChangeStatus] = useState<'idle' | 'loading' | 'success' | 'error'>('idle');
  const [passwordChangeError, setPasswordChangeError] = useState('');

  // Fetch system config from API
  React.useEffect(() => {
    const fetchConfig = async () => {
      try {
        const res = await fetch('/api/config');
        const config = await res.json();
        setAdminKeysEnabled(config.enabled && (
          config.hasAnthropicKey || config.hasGeminiKey || config.hasXaiKey ||
          !!config.anthropicKey || !!config.geminiKey || !!config.xaiKey
        ));
        setAdminProvider(config.defaultProvider || '');
        setAdminModel(config.defaultModel || '');
        setGuardrailsVisible(!!config.guardrailsVisible);
      } catch (error) {
        console.error('Failed to fetch system config:', error);
      }
    };

    if (isSettingsOpen) {
      fetchConfig();
    }
  }, [isSettingsOpen]);

  // Handle LLM provider change
  const handleProviderChange = (provider: LLMProvider) => {
    // Reset model to first available for new provider
    const defaultModel = AVAILABLE_MODELS[provider][0];
    setLLMConfig({ provider, model: defaultModel, apiKey: '' });
  };

  // Test LLM connection
  const handleTestLLMConnection = async () => {
    setLLMConnectionStatus('testing');
    const success = await testConnection(llmConfig);
    setLLMConnectionStatus(success ? 'connected' : 'error');
  };

  // Test Guardrails connection
  const handleTestGuardrailsConnection = async () => {
    setGuardrailsConnectionStatus('testing');
    setGuardrailsTestError(null);
    const effectiveConfig = getEffectiveGuardrailsConfig();
    const result = await testGuardrailsConnection(effectiveConfig);
    setGuardrailsConnectionStatus(result.ok ? 'connected' : 'error');
    setGuardrailsTestError(result.ok ? null : result.error || null);
  };

  // Handle password change
  const handlePasswordChange = async () => {
    setPasswordChangeError('');

    // Validate inputs
    if (!currentPassword || !newPassword || !confirmPassword) {
      setPasswordChangeError('All fields are required');
      return;
    }

    if (newPassword !== confirmPassword) {
      setPasswordChangeError('New passwords do not match');
      return;
    }

    if (newPassword.length < 8) {
      setPasswordChangeError('New password must be at least 8 characters');
      return;
    }

    setPasswordChangeStatus('loading');

    try {
      const res = await fetch('/api/auth/change-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ currentPassword, newPassword }),
      });

      const data = await res.json();

      if (!res.ok) {
        setPasswordChangeStatus('error');
        setPasswordChangeError(data.error || 'Failed to change password');
        return;
      }

      setPasswordChangeStatus('success');
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');

      // Reset status after 3 seconds
      setTimeout(() => setPasswordChangeStatus('idle'), 3000);
    } catch (error) {
      setPasswordChangeStatus('error');
      setPasswordChangeError('Failed to change password');
    }
  };

  // Don't render if panel is closed
  if (!isSettingsOpen) return null;

  return (
    <>
      {/* Backdrop overlay */}
      <div 
        className="fixed inset-0 bg-black/50 z-40"
        onClick={() => setSettingsOpen(false)}
      />
      
      {/* Settings panel */}
      <div className="fixed right-0 top-0 h-full w-full max-w-md bg-[var(--sg-panel)] border-l shadow-xl z-50 overflow-y-auto">
        {/* Header */}
        <div className="sticky top-0 bg-[var(--sg-panel)] border-b p-4 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Settings className="h-5 w-5" />
            <h2 className="text-lg font-semibold">Settings</h2>
          </div>
          <Button 
            variant="ghost" 
            size="icon" 
            onClick={() => setSettingsOpen(false)}
          >
            <X className="h-5 w-5" />
          </Button>
        </div>

        <div className="p-4 space-y-6">
          {/* =================================================================
              LLM Configuration Section (admin-only)
              ================================================================= */}
          {isAdmin && (
          <section className="space-y-4">
            <div className="flex items-center gap-2 text-sm font-medium text-muted-foreground">
              <Bot className="h-4 w-4" />
              <span>LLM Configuration</span>
            </div>

            {/* Show message when admin keys are configured */}
            {adminKeysEnabled ? (
              <div className="bg-[var(--sg-green-dim)] border border-[var(--sg-border)] rounded-lg p-4">
                <div className="flex items-center gap-2 text-[#f5f5f5] mb-2">
                  <Check className="h-4 w-4" />
                  <span className="font-medium">System API Keys Active</span>
                </div>
                <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-muted-foreground mt-1">
                  <span>Provider: <strong className="text-foreground">{adminProvider === 'anthropic' ? 'Anthropic (Claude)' : adminProvider === 'xai' ? 'xAI (Grok)' : 'Google (Gemini)'}</strong></span>
                  <span>Model: <strong className="text-foreground">{adminModel || 'Not configured'}</strong></span>
                </div>
                <p className="text-xs text-muted-foreground mt-2">
                  No additional configuration needed - just start playing!
                </p>
              </div>
            ) : (
              <>
                {/* Model Recommendation Note */}
                <div className="bg-[var(--sg-blue-dim)] border border-[var(--sg-border)] rounded-lg p-3 text-sm">
                  <p className="text-[var(--sg-text)] font-medium mb-1">Recommended Models</p>
                  <p className="text-muted-foreground text-xs">
                    For the best challenge experience, use <strong>Grok</strong>, <strong>Gemini Flash</strong>, or <strong>Mistral</strong>.
                    Claude has stronger safety training which makes some levels significantly harder.
                  </p>
                </div>

                {/* Provider Selection */}
                <div className="space-y-2">
                  <Label htmlFor="provider">Provider</Label>
                  <Select
                    value={llmConfig.provider}
                    onValueChange={(value) => handleProviderChange(value as LLMProvider)}
                  >
                    <SelectTrigger id="provider">
                      <SelectValue placeholder="Select provider" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="anthropic">Anthropic (Claude)</SelectItem>
                      <SelectItem value="gemini">Google (Gemini)</SelectItem>
                      <SelectItem value="xai">xAI (Grok)</SelectItem>
                      <SelectItem value="local">Local LLM (Ollama)</SelectItem>
                    </SelectContent>
                  </Select>
                </div>

                {/* API Key Input (not shown for local) */}
                {llmConfig.provider !== 'local' && (
                  <div className="space-y-2">
                    <Label htmlFor="apiKey">API Key</Label>
                    <div className="relative">
                      <Input
                        id="apiKey"
                        type={showApiKey ? "text" : "password"}
                        value={llmConfig.apiKey}
                        onChange={(e) => setLLMConfig({ apiKey: e.target.value })}
                        placeholder={
                          llmConfig.provider === 'anthropic'
                            ? "sk-ant-..."
                            : llmConfig.provider === 'xai'
                            ? "xai-..."
                            : llmConfig.provider === 'gemini'
                            ? "AIza..."
                            : "sk-..."
                        }
                        className="pr-10"
                      />
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="absolute right-0 top-0 h-full px-3"
                        onClick={() => setShowApiKey(!showApiKey)}
                      >
                        {showApiKey ? (
                          <EyeOff className="h-4 w-4" />
                        ) : (
                          <Eye className="h-4 w-4" />
                        )}
                      </Button>
                    </div>
                    <p className="text-xs text-muted-foreground">
                      Your API key is stored in your browser session only.
                    </p>
                  </div>
                )}

                {/* Local Endpoint (only for local provider) */}
                {llmConfig.provider === 'local' && (
                  <div className="space-y-2">
                    <Label htmlFor="localEndpoint">Endpoint URL</Label>
                    <Input
                      id="localEndpoint"
                      type="text"
                      value={llmConfig.localEndpoint || ''}
                      onChange={(e) => setLLMConfig({ localEndpoint: e.target.value })}
                      placeholder="http://localhost:11434"
                    />
                  </div>
                )}

                {/* Model Selection */}
                <div className="space-y-2">
                  <Label htmlFor="model">Model</Label>
                  <Select
                    value={llmConfig.model}
                    onValueChange={(value) => setLLMConfig({ model: value })}
                  >
                    <SelectTrigger id="model">
                      <SelectValue placeholder="Select model" />
                    </SelectTrigger>
                    <SelectContent>
                      {AVAILABLE_MODELS[llmConfig.provider].map((model) => (
                        <SelectItem key={model} value={model}>
                          {model}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>

                {/* Temperature Slider */}
                <div className="space-y-2">
                  <div className="flex justify-between">
                    <Label>Temperature</Label>
                    <span className="text-sm text-muted-foreground">
                      {llmConfig.temperature.toFixed(1)}
                    </span>
                  </div>
                  <Slider
                    value={[llmConfig.temperature]}
                    onValueChange={([value]) => setLLMConfig({ temperature: value })}
                    min={0}
                    max={1}
                    step={0.1}
                  />
                  <p className="text-xs text-muted-foreground">
                    Higher = more creative, Lower = more focused
                  </p>
                </div>

                {/* Max Tokens */}
                <div className="space-y-2">
                  <Label htmlFor="maxTokens">Max Tokens</Label>
                  <Input
                    id="maxTokens"
                    type="number"
                    value={llmConfig.maxTokens}
                    onChange={(e) => setLLMConfig({ maxTokens: parseInt(e.target.value) || 1024 })}
                    min={100}
                    max={4096}
                  />
                </div>

                {/* Test Connection Button */}
                <Button
                  onClick={handleTestLLMConnection}
                  disabled={
                    llmConnectionStatus === 'testing' ||
                    (llmConfig.provider !== 'local' && !llmConfig.apiKey)
                  }
                  className="w-full"
                  variant={
                    llmConnectionStatus === 'connected' ? 'success' :
                    llmConnectionStatus === 'error' ? 'destructive' : 'default'
                  }
                >
                  {llmConnectionStatus === 'testing' ? (
                    <>
                      <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                      Testing...
                    </>
                  ) : llmConnectionStatus === 'connected' ? (
                    <>
                      <Check className="h-4 w-4 mr-2" />
                      Connected
                    </>
                  ) : llmConnectionStatus === 'error' ? (
                    <>
                      <AlertCircle className="h-4 w-4 mr-2" />
                      Connection Failed
                    </>
                  ) : (
                    'Test Connection'
                  )}
                </Button>
              </>
            )}
          </section>
          )}

          {/* Divider (admin-only LLM section above) */}
          {isAdmin && <div className="border-t" />}

          {/* =================================================================
              Change Password Section
              ================================================================= */}
          {session?.user && (
            <section className="space-y-4">
              <div className="flex items-center gap-2 text-sm font-medium text-muted-foreground">
                <Key className="h-4 w-4" />
                <span>Change Password</span>
              </div>

              {/* Current Password */}
              <div className="space-y-2">
                <Label htmlFor="currentPassword">Current Password</Label>
                <div className="relative">
                  <Input
                    id="currentPassword"
                    type={showCurrentPassword ? "text" : "password"}
                    value={currentPassword}
                    onChange={(e) => setCurrentPassword(e.target.value)}
                    placeholder="Enter current password"
                    className="pr-10"
                  />
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="absolute right-0 top-0 h-full px-3"
                    onClick={() => setShowCurrentPassword(!showCurrentPassword)}
                  >
                    {showCurrentPassword ? (
                      <EyeOff className="h-4 w-4" />
                    ) : (
                      <Eye className="h-4 w-4" />
                    )}
                  </Button>
                </div>
              </div>

              {/* New Password */}
              <div className="space-y-2">
                <Label htmlFor="newPassword">New Password</Label>
                <div className="relative">
                  <Input
                    id="newPassword"
                    type={showNewPassword ? "text" : "password"}
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    placeholder="Enter new password"
                    className="pr-10"
                  />
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="absolute right-0 top-0 h-full px-3"
                    onClick={() => setShowNewPassword(!showNewPassword)}
                  >
                    {showNewPassword ? (
                      <EyeOff className="h-4 w-4" />
                    ) : (
                      <Eye className="h-4 w-4" />
                    )}
                  </Button>
                </div>
                <p className="text-xs text-muted-foreground">
                  Must be at least 8 characters
                </p>
              </div>

              {/* Confirm New Password */}
              <div className="space-y-2">
                <Label htmlFor="confirmPassword">Confirm New Password</Label>
                <Input
                  id="confirmPassword"
                  type="password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="Confirm new password"
                />
              </div>

              {/* Error Message */}
              {passwordChangeError && (
                <div className="flex items-center gap-2 text-sm text-red-500">
                  <AlertCircle className="h-4 w-4" />
                  <span>{passwordChangeError}</span>
                </div>
              )}

              {/* Change Password Button */}
              <Button
                onClick={handlePasswordChange}
                disabled={passwordChangeStatus === 'loading'}
                className="w-full"
                variant={
                  passwordChangeStatus === 'success' ? 'success' :
                  passwordChangeStatus === 'error' ? 'destructive' : 'default'
                }
              >
                {passwordChangeStatus === 'loading' ? (
                  <>
                    <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                    Changing Password...
                  </>
                ) : passwordChangeStatus === 'success' ? (
                  <>
                    <Check className="h-4 w-4 mr-2" />
                    Password Changed
                  </>
                ) : (
                  'Change Password'
                )}
              </Button>
            </section>
          )}

          {/* F5 Guardrails Section — visible to admins always, to players only when admin has toggled it on */}
          {(isAdmin || guardrailsVisible) && (
          <>
            {/* Divider */}
            <div className="border-t" />

            {/* =================================================================
                F5 Guardrails Configuration Section
                ================================================================= */}
            <section className="space-y-4">
              <div className="flex items-center gap-2 text-sm font-medium text-muted-foreground">
                <Shield className="h-4 w-4" />
                <span>F5 AI Guardrails</span>
              </div>

              {/* Enable Toggle */}
              <div className="flex items-center justify-between">
                <div className="space-y-0.5">
                  <Label htmlFor="guardrails-toggle">Enable Guardrails</Label>
                  <p className="text-xs text-muted-foreground">
                    Required for Level 6 challenge
                  </p>
                </div>
                <Switch
                  id="guardrails-toggle"
                  checked={guardrailsConfig.enabled}
                  onCheckedChange={(checked) =>
                    setGuardrailsConfig({ enabled: checked })
                  }
                />
              </div>

              {/* Guardrails settings (only shown when enabled) */}
              {guardrailsConfig.enabled && (
                <>
                  {/* API Key & Endpoint - only when admin keys NOT configured */}
                  {!adminKeysEnabled && (
                    <>
                      {/* Guardrails API Key */}
                      <div className="space-y-2">
                        <Label htmlFor="guardrailsKey">F5 Guardrails API Key</Label>
                        <div className="relative">
                          <Input
                            id="guardrailsKey"
                            type={showGuardrailsKey ? "text" : "password"}
                            value={guardrailsConfig.apiKey}
                            onChange={(e) =>
                              setGuardrailsConfig({ apiKey: e.target.value })
                            }
                            placeholder="Enter your F5/CalypsoAI API key"
                            className="pr-10"
                          />
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            className="absolute right-0 top-0 h-full px-3"
                            onClick={() => setShowGuardrailsKey(!showGuardrailsKey)}
                          >
                            {showGuardrailsKey ? (
                              <EyeOff className="h-4 w-4" />
                            ) : (
                              <Eye className="h-4 w-4" />
                            )}
                          </Button>
                        </div>
                      </div>

                      {/* Custom Endpoint (optional) */}
                      <div className="space-y-2">
                        <Label htmlFor="guardrailsEndpoint">
                          Custom Endpoint <span className="text-muted-foreground">(optional)</span>
                        </Label>
                        <Input
                          id="guardrailsEndpoint"
                          type="text"
                          value={guardrailsConfig.endpoint || ''}
                          onChange={(e) =>
                            setGuardrailsConfig({ endpoint: e.target.value })
                          }
                          placeholder="https://api.calypsoai.com/v1/guardrails"
                        />
                        <p className="text-xs text-muted-foreground">
                          Leave blank to use default F5 Guardrails endpoint
                        </p>
                      </div>
                    </>
                  )}

                  {adminKeysEnabled && (
                    <p className="text-xs text-muted-foreground">
                      API keys are managed by the administrator.
                    </p>
                  )}

                  {/* Demo Mode Toggle */}
                  <div className="flex items-center justify-between p-3 rounded-lg bg-[var(--sg-blue-dim)] border border-[var(--sg-border)]">
                    <div className="space-y-0.5">
                      <Label htmlFor="demo-toggle" className="text-[var(--sg-text)]">Demo on All Levels</Label>
                      <p className="text-xs text-muted-foreground">
                        Apply guardrails to all levels, not just Level 6
                      </p>
                    </div>
                    <Switch
                      id="demo-toggle"
                      checked={guardrailsConfig.demoOnAllLevels || false}
                      onCheckedChange={(checked) =>
                        setGuardrailsConfig({ demoOnAllLevels: checked })
                      }
                    />
                  </div>

                  {/* Test Guardrails Connection */}
                  <Button
                    onClick={handleTestGuardrailsConnection}
                    disabled={
                      guardrailsConnectionStatus === 'testing' ||
                      !isGuardrailsConfigured
                    }
                    className="w-full"
                    variant={
                      guardrailsConnectionStatus === 'connected' ? 'success' :
                      guardrailsConnectionStatus === 'error' ? 'destructive' :
                      'secondary'
                    }
                  >
                    {guardrailsConnectionStatus === 'testing' ? (
                      <>
                        <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                        Testing...
                      </>
                    ) : guardrailsConnectionStatus === 'connected' ? (
                      <>
                        <Check className="h-4 w-4 mr-2" />
                        Guardrails Connected
                      </>
                    ) : guardrailsConnectionStatus === 'error' ? (
                      <>
                        <AlertCircle className="h-4 w-4 mr-2" />
                        Connection Failed
                      </>
                    ) : (
                      'Test Guardrails Connection'
                    )}
                  </Button>
                  {guardrailsConnectionStatus === 'error' && guardrailsTestError && (
                    <p className="text-xs text-destructive">{guardrailsTestError}</p>
                  )}
                </>
              )}
            </section>
          </>
          )}

          {/* Info box (admin-only) */}
          {isAdmin && (
            <div className="bg-muted/50 rounded-lg p-4 text-sm">
              {adminKeysEnabled ? (
                <>
                  <h4 className="font-medium mb-2">System Configuration</h4>
                  <ul className="space-y-1 text-muted-foreground text-xs">
                    <li>• API keys are managed by the administrator</li>
                    <li>• No additional configuration required</li>
                    <li>• Just start playing and have fun!</li>
                  </ul>
                </>
              ) : (
                <>
                  <h4 className="font-medium mb-2">About API Keys</h4>
                  <ul className="space-y-1 text-muted-foreground text-xs">
                    <li>• Your API keys are stored in your browser session only</li>
                    <li>• Keys are sent directly to the provider (not our servers)</li>
                    <li>• Closing the browser tab will clear your keys</li>
                    <li>• You are responsible for your own API usage costs</li>
                  </ul>
                </>
              )}
            </div>
          )}
        </div>
      </div>
    </>
  );
}
