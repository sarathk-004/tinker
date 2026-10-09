-- Up Migration
-- Requirements: what a diagram has to do (functional) and how well (non-functional). They belong to one diagram and live apart from its
-- drawing, so editing one is not a new version of the drawing.

CREATE TABLE diagram_requirements (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  diagram_id uuid NOT NULL REFERENCES diagrams(id) ON DELETE CASCADE,
  kind       varchar(16) NOT NULL CHECK (kind IN ('FUNCTIONAL', 'NON_FUNCTIONAL')),
  category   varchar(16) CHECK (category IN ('AVAILABILITY', 'PERFORMANCE', 'SCALABILITY', 'SECURITY', 'DURABILITY', 'CONSISTENCY', 'OBSERVABILITY', 'COMPLIANCE', 'COST', 'OTHER')),
  title      varchar(140) NOT NULL,
  detail     varchar(1000),
  target     varchar(80),
  priority   varchar(8) NOT NULL DEFAULT 'MUST' CHECK (priority IN ('MUST', 'SHOULD', 'COULD')),
  node_ids   jsonb NOT NULL DEFAULT '[]'::jsonb,
  edge_ids   jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (kind = 'NON_FUNCTIONAL' OR category IS NULL)
);
CREATE INDEX diagram_requirements_diagram_idx ON diagram_requirements (diagram_id, created_at);

-- Same access policy as every other table: server-only role, RLS on with no policies.
ALTER TABLE public.diagram_requirements ENABLE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON public.diagram_requirements FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON public.diagram_requirements FROM authenticated;
  END IF;
END $$;

-- Down Migration
DROP TABLE IF EXISTS diagram_requirements;
