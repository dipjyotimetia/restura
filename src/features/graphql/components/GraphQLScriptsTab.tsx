import ScriptsEditor from '@/features/scripts/components/ScriptsEditor';
import type { HttpRequest } from '@/types';

interface GraphQLScriptsTabProps {
  request: HttpRequest;
  onChange: (updates: Partial<HttpRequest>) => void;
}

/** Scripts and response variables of a GraphQL request. */
export function GraphQLScriptsTab({ request, onChange }: GraphQLScriptsTabProps) {
  return (
    <div className="overflow-auto h-full">
      <ScriptsEditor
        preRequestScript={request.preRequestScript || ''}
        testScript={request.testScript || ''}
        onPreRequestScriptChange={(preRequestScript) => onChange({ preRequestScript })}
        onTestScriptChange={(testScript) => onChange({ testScript })}
        responseVariables={request.responseVariables}
        onResponseVariablesChange={(responseVariables) => onChange({ responseVariables })}
      />
    </div>
  );
}
