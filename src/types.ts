export interface CollectionSummary {
  namespace: string;
  name: string;
  description: string;
  latest_version: string;
  download_count: number;
  deprecated: boolean;
}

export interface CollectionContent {
  name: string;
  description: string;
  content_type: "module" | "role" | "plugin" | "doc_fragments";
}

export interface FieldSpec {
  type: string;
  description: string;
  required?: boolean;
  choices?: string[];
  default?: unknown;
  contains?: Record<string, FieldSpec>;
  elements?: string;
  sample?: unknown;
  returned?: string;
  returned_when?: string;
}

export interface ModuleSpec {
  fqcn: string;
  short_description: string;
  inputs: Record<string, FieldSpec>;
  outputs: Record<string, FieldSpec>;
  grade: {
    has_contains: boolean;
    has_sample: boolean;
    has_required: boolean;
    score: string;
  };
}

export interface RoleSpec {
  fqcn: string;
  short_description: string;
  inputs: Record<string, FieldSpec> | null;
  outputs: Record<string, FieldSpec> | null;
  grade: {
    has_argument_specs: boolean;
    has_output_specs: boolean;
    score: string;
  };
}

export interface CollectionGrade {
  namespace: string;
  name: string;
  grade: string;
  module_return_score: number;
  role_output_score: number;
  modules_total: number;
  modules_with_contains: number;
  roles_total: number;
  roles_with_output_specs: number;
}
