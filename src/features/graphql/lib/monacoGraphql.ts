import type * as Monaco from 'monaco-editor';

// Monaco language registrations are process-wide. Reinstalling the tokenizer
// and configuration for every editor mount creates redundant provider work.
const configuredMonacoInstances = new WeakSet<object>();

export function registerGraphQLLanguage(monaco: typeof Monaco) {
  if (configuredMonacoInstances.has(monaco)) return;
  configuredMonacoInstances.add(monaco);

  // A host integration may already own the language id. Still install our
  // tokenizer and language configuration so GraphQL remains fully usable.
  const languages = monaco.languages.getLanguages();
  if (!languages.some((lang) => lang.id === 'graphql')) {
    monaco.languages.register({
      id: 'graphql',
      extensions: ['.graphql', '.gql'],
      aliases: ['GraphQL', 'graphql'],
      mimetypes: ['application/graphql'],
    });
  }

  monaco.languages.setMonarchTokensProvider('graphql', {
    keywords: [
      'query',
      'mutation',
      'subscription',
      'fragment',
      'on',
      'type',
      'interface',
      'union',
      'enum',
      'input',
      'extend',
      'scalar',
      'schema',
      'directive',
      'implements',
    ],

    typeKeywords: ['Int', 'Float', 'String', 'Boolean', 'ID'],

    operators: ['=', '!', '?', ':', '&', '|'],

    symbols: /[=!?:&|]+/,

    escapes: /\\(?:["\\/bfnrt]|u[0-9A-Fa-f]{4})/,

    tokenizer: {
      root: [
        // Comments
        [/#.*$/, 'comment'],

        // Strings
        [/"""/, 'string', '@multilineString'],
        [/"([^"\\]|\\.)*$/, 'string.invalid'],
        [/"/, 'string', '@string'],

        // Numbers
        [/-?\d+\.\d+([eE][+-]?\d+)?/, 'number.float'],
        [/-?\d+([eE][+-]?\d+)?/, 'number'],

        // Variables
        [/\$[a-zA-Z_]\w*/, 'variable'],

        // Directives
        [/@[a-zA-Z_]\w*/, 'annotation'],

        // Identifiers and keywords
        [
          /[a-zA-Z_]\w*/,
          {
            cases: {
              '@keywords': 'keyword',
              '@typeKeywords': 'type',
              '@default': 'identifier',
            },
          },
        ],

        // Delimiters
        [/[{}()[\]]/, '@brackets'],
        [/[,:]/, 'delimiter'],

        // Operators
        [/@symbols/, 'operator'],

        // Whitespace
        [/\s+/, 'white'],
      ],

      string: [
        [/[^\\"]+/, 'string'],
        [/@escapes/, 'string.escape'],
        [/\\./, 'string.escape.invalid'],
        [/"/, 'string', '@pop'],
      ],

      multilineString: [
        [/[^"]+/, 'string'],
        [/"""/, 'string', '@pop'],
        [/"/, 'string'],
      ],
    },
  });

  monaco.languages.setLanguageConfiguration('graphql', {
    comments: {
      lineComment: '#',
    },
    brackets: [
      ['{', '}'],
      ['[', ']'],
      ['(', ')'],
    ],
    autoClosingPairs: [
      { open: '{', close: '}' },
      { open: '[', close: ']' },
      { open: '(', close: ')' },
      { open: '"', close: '"' },
      { open: '"""', close: '"""' },
    ],
    surroundingPairs: [
      { open: '{', close: '}' },
      { open: '[', close: ']' },
      { open: '(', close: ')' },
      { open: '"', close: '"' },
    ],
    folding: {
      markers: {
        start: /^\s*#\s*region\b/,
        end: /^\s*#\s*endregion\b/,
      },
    },
    indentationRules: {
      increaseIndentPattern: /^\s*.*\{\s*$/,
      decreaseIndentPattern: /^\s*\}/,
    },
  });
}
