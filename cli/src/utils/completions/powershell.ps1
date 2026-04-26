using namespace System.Management.Automation
using namespace System.Management.Automation.Language

Register-ArgumentCompleter -CommandName denv -ScriptBlock {
    param($wordToComplete, $commandAst, $cursorPosition)

    $commands = @(
        @{ Name = 'login'; Description = 'Authenticate with DenV' }
        @{ Name = 'init'; Description = 'Initialize local workspace' }
        @{ Name = 'status'; Description = 'Show workspace status' }
        @{ Name = 'use'; Description = 'Link project to current directory' }
        @{ Name = 'logout'; Description = 'Log out of DenV' }
        @{ Name = 'context'; Description = 'Manage project contexts' }
        @{ Name = 'secret'; Description = 'Manage secrets' }
        @{ Name = 'project'; Description = 'Manage projects' }
        @{ Name = 'run'; Description = 'Run command with secrets' }
        @{ Name = 'docker'; Description = 'Docker integration' }
        @{ Name = 'kubernetes'; Description = 'Kubernetes integration' }
        @{ Name = 'completion'; Description = 'Shell completion' }
    )

    $secretCommands = @(
        @{ Name = 'set'; Description = 'Set a secret' }
        @{ Name = 'get'; Description = 'Get a secret' }
        @{ Name = 'list'; Description = 'List secrets' }
        @{ Name = 'pull'; Description = 'Pull secrets to .env' }
        @{ Name = 'push'; Description = 'Push .env to DenV' }
        @{ Name = 'delete'; Description = 'Delete a secret' }
        @{ Name = 'versions'; Description = 'Show secret versions' }
        @{ Name = 'rollback'; Description = 'Rollback secret version' }
        @{ Name = 'migrate'; Description = 'Migrate legacy secrets' }
    )

    $projectCommands = @(
        @{ Name = 'create'; Description = 'Create a new project' }
        @{ Name = 'add-member'; Description = 'Add project member' }
        @{ Name = 'revoke-member'; Description = 'Revoke member access' }
    )

    $dockerCommands = @(
        @{ Name = 'build'; Description = 'Build Docker image with secrets' }
        @{ Name = 'run'; Description = 'Run container with secrets' }
        @{ Name = 'compose'; Description = 'Generate docker-compose with secrets' }
        @{ Name = 'manifest'; Description = 'Generate Dockerfile template' }
    )

    $k8sCommands = @(
        @{ Name = 'manifest'; Description = 'Generate Kubernetes manifests' }
        @{ Name = 'inject'; Description = 'Inject secrets into pod' }
    )

    $contextCommands = @(
        @{ Name = 'list'; Description = 'List linked projects' }
        @{ Name = 'set'; Description = 'Set current project' }
        @{ Name = 'remove'; Description = 'Remove linked project' }
        @{ Name = 'env'; Description = 'Set default environment' }
    )

    $completionCommands = @(
        @{ Name = 'install'; Description = 'Install completion to shell' }
        @{ Name = 'generate'; Description = 'Generate completion script' }
    )

    $environments = @('development', 'staging', 'production')

    $command = $commandAst.CommandElements[0].Value
    $subcommand = $commandAst.CommandElements[1]?.Value
    $option = $commandAst.CommandElements | Where-Object { $_.Value -like '-*' }

    if ($subcommand -eq 'secret') {
        $completionResults = $secretCommands | Where-Object { $_.Name -like "$wordToComplete*" }
        foreach ($cmd in $completionResults) {
            [CompletionResult]::new($cmd.Name, $cmd.Name, 'ParameterValue', $cmd.Description)
        }
    }
    elseif ($subcommand -eq 'project') {
        $completionResults = $projectCommands | Where-Object { $_.Name -like "$wordToComplete*" }
        foreach ($cmd in $completionResults) {
            [CompletionResult]::new($cmd.Name, $cmd.Name, 'ParameterValue', $cmd.Description)
        }
    }
    elseif ($subcommand -eq 'docker') {
        $completionResults = $dockerCommands | Where-Object { $_.Name -like "$wordToComplete*" }
        foreach ($cmd in $completionResults) {
            [CompletionResult]::new($cmd.Name, $cmd.Name, 'ParameterValue', $cmd.Description)
        }
    }
    elseif ($subcommand -eq 'kubernetes' -or $subcommand -eq 'k8s') {
        $completionResults = $k8sCommands | Where-Object { $_.Name -like "$wordToComplete*" }
        foreach ($cmd in $completionResults) {
            [CompletionResult]::new($cmd.Name, $cmd.Name, 'ParameterValue', $cmd.Description)
        }
    }
    elseif ($subcommand -eq 'context') {
        $completionResults = $contextCommands | Where-Object { $_.Name -like "$wordToComplete*" }
        foreach ($cmd in $completionResults) {
            [CompletionResult]::new($cmd.Name, $cmd.Name, 'ParameterValue', $cmd.Description)
        }
    }
    elseif ($subcommand -eq 'completion') {
        $completionResults = $completionCommands | Where-Object { $_.Name -like "$wordToComplete*" }
        foreach ($cmd in $completionResults) {
            [CompletionResult]::new($cmd.Name, $cmd.Name, 'ParameterValue', $cmd.Description)
        }
    }
    elseif ($option -eq '--env') {
        $completionResults = $environments | Where-Object { $_ -like "$wordToComplete*" }
        foreach ($env in $completionResults) {
            [CompletionResult]::new($env, $env, 'ParameterValue', "Environment: $env")
        }
    }
    elseif (-not $subcommand) {
        $completionResults = $commands | Where-Object { $_.Name -like "$wordToComplete*" }
        foreach ($cmd in $completionResults) {
            [CompletionResult]::new($cmd.Name, $cmd.Name, 'ParameterValue', $cmd.Description)
        }
    }
}
