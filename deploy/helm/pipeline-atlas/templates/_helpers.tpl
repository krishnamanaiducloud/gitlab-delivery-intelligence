{{- define "pipeline-atlas.name" -}}
{{- default .Chart.Name .Values.nameOverride | trunc 63 | trimSuffix "-" }}
{{- end }}

{{- define "pipeline-atlas.fullname" -}}
{{- if .Values.fullnameOverride }}
{{- .Values.fullnameOverride | trunc 63 | trimSuffix "-" }}
{{- else }}
{{- printf "%s-%s" .Release.Name (include "pipeline-atlas.name" .) | trunc 63 | trimSuffix "-" }}
{{- end }}
{{- end }}

{{- define "pipeline-atlas.labels" -}}
helm.sh/chart: {{ .Chart.Name }}-{{ .Chart.Version | replace "+" "_" }}
app.kubernetes.io/name: {{ include "pipeline-atlas.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
app.kubernetes.io/version: {{ .Chart.AppVersion | quote }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
{{- end }}

{{- define "pipeline-atlas.selectorLabels" -}}
app.kubernetes.io/name: {{ include "pipeline-atlas.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end }}

{{- define "pipeline-atlas.serviceAccountName" -}}
{{- if .Values.serviceAccount.create }}
{{- default (include "pipeline-atlas.fullname" .) .Values.serviceAccount.name }}
{{- else }}
{{- default "default" .Values.serviceAccount.name }}
{{- end }}
{{- end }}

{{- define "pipeline-atlas.secretName" -}}
{{- if .Values.secret.existingSecret }}
{{- .Values.secret.existingSecret | trunc 63 | trimSuffix "-" }}
{{- else if .Values.secret.name }}
{{- .Values.secret.name | trunc 63 | trimSuffix "-" }}
{{- else }}
{{- include "pipeline-atlas.fullname" . }}
{{- end }}
{{- end }}

{{- define "pipeline-atlas.ssoSecretName" -}}
{{- if .Values.sso.sessionSecret.existingSecret }}
{{- .Values.sso.sessionSecret.existingSecret | trunc 63 | trimSuffix "-" }}
{{- else if .Values.sso.sessionSecret.secretName }}
{{- .Values.sso.sessionSecret.secretName | trunc 63 | trimSuffix "-" }}
{{- else }}
{{- printf "%s-sso" (include "pipeline-atlas.fullname" .) | trunc 63 | trimSuffix "-" }}
{{- end }}
{{- end }}
